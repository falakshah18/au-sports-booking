import { useEffect, useEffectEvent, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), iframe, [contenteditable="true"], ' +
  '[tabindex]:not([tabindex="-1"])';

/** Stack so that only the top-most open dialog handles Tab / Esc. */
const trapStack: symbol[] = [];
let scrollLocks = 0;
let previousOverflow = '';

function focusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/**
 * Where focus goes when the element that opened a dialog is gone: the page heading inside the
 * main content, else the main content itself (made focusable with tabindex="-1" if needed).
 */
export function focusMainContent(): void {
  const main = document.getElementById('main');
  const target = main?.querySelector<HTMLElement>('h1') ?? main;
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: target === main });
}

/** How long to keep watching the restored element in case the page removes it (a refetch). */
const RETURN_WATCH_MS = 10_000;

/**
 * Put focus back on `element` when a dialog closes (WCAG 2.4.3). If it is already gone (the row
 * that opened it was deleted) focus goes to the main content, never to <body>; and if the page
 * removes it a moment later (the list refetched after a cancel or delete) the same happens then.
 */
function restoreFocus(element: HTMLElement | null): void {
  if (!element?.isConnected || typeof element.focus !== 'function') {
    focusMainContent();
    return;
  }
  element.focus();
  if (typeof MutationObserver === 'undefined') return;
  const observer = new MutationObserver(() => {
    if (element.isConnected) return;
    stop();
    const active = document.activeElement;
    if (!active || active === document.body) focusMainContent();
  });
  const timer = window.setTimeout(() => stop(), RETURN_WATCH_MS);
  function stop() {
    observer.disconnect();
    window.clearTimeout(timer);
    document.removeEventListener('focusin', onFocusIn);
  }
  function onFocusIn(event: FocusEvent) {
    if (event.target !== element) stop();
  }
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('focusin', onFocusIn);
}

export interface FocusTrapOptions {
  onEscape?: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Lock page scroll while active (default true). */
  lockScroll?: boolean;
}

/**
 * Keeps keyboard focus inside `containerRef` while mounted, closes on Esc, restores focus to
 * the previously focused element on unmount (or the main content when it is gone), and
 * (optionally) locks page scroll.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  { onEscape, initialFocusRef, lockScroll = true }: FocusTrapOptions = {},
) {
  const handleEscape = useEffectEvent(() => onEscape?.());

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const token = Symbol('focus-trap');
    trapStack.push(token);
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const initial = initialFocusRef?.current ?? focusables(container)[0] ?? container;
    initial.focus();

    if (lockScroll) {
      if (scrollLocks === 0) {
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
      }
      scrollLocks += 1;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (trapStack[trapStack.length - 1] !== token || !container) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        handleEscape();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables(container);
      if (items.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !container.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !container.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = trapStack.indexOf(token);
      if (index !== -1) trapStack.splice(index, 1);
      if (lockScroll) {
        scrollLocks -= 1;
        if (scrollLocks === 0) document.body.style.overflow = previousOverflow;
      }
      restoreFocus(previouslyFocused);
    };
  }, [containerRef, initialFocusRef, lockScroll]);
}
