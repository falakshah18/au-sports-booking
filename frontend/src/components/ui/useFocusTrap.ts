import { useEffect, useEffectEvent, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), iframe, [contenteditable="true"], ' +
  '[tabindex]:not([tabindex="-1"])';

/** Stack so that only the top-most open dialog handles Tab / Esc. */
const trapStack: { token: symbol; container: HTMLElement }[] = [];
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
 * `preventScroll` keeps the page where it is (a closing sheet does, so the reader keeps their
 * place); by default only <main> itself is focused without scrolling.
 */
export function focusMainContent({ preventScroll }: { preventScroll?: boolean } = {}): void {
  const main = document.getElementById('main');
  const target = main?.querySelector<HTMLElement>('h1') ?? main;
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: preventScroll ?? target === main });
}

/**
 * The control last clicked or tapped, as long as focus has not moved since. Safari (macOS, iOS,
 * iPadOS) and Firefox on a Mac do not focus a button that is clicked or tapped, so a dialog opened
 * that way finds focus on <body> (or still on the field being typed in): this is the control it
 * was opened from (review of #354, round 4). Watched from the start, so the first tap counts.
 */
let tapped: HTMLElement | null = null;

if (typeof document !== 'undefined') {
  document.addEventListener(
    'click',
    (event) => {
      tapped =
        event.target instanceof Element ? event.target.closest<HTMLElement>(FOCUSABLE) : null;
    },
    true,
  );
  // Focus moved (Tab, a click in Chrome, a script): what has focus now is the place to go back to.
  document.addEventListener(
    'focusin',
    () => {
      tapped = null;
    },
    true,
  );
}

/** What a dialog opening now was opened from: the control just tapped, else what has focus. */
export function openerNow(): HTMLElement | null {
  if (tapped?.isConnected) return tapped;
  return document.activeElement as HTMLElement | null;
}

/** How long to keep watching the restored element in case the page removes it (a refetch). */
const RETURN_WATCH_MS = 10_000;

/** The open dialog (focus trap) still on screen on top, if any. */
function openTrap(): HTMLElement | undefined {
  for (let i = trapStack.length - 1; i >= 0; i -= 1) {
    if (trapStack[i].container.isConnected) return trapStack[i].container;
  }
  return undefined;
}

/** Focus is nowhere: on <body>, or on an element that has left the page. */
function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

/**
 * Where focus goes when a dialog closes and the element that opened it is gone (or was <body>):
 * the dialog still open under it (itself, or its first control), else the main content. Never
 * <body>, never behind an open dialog.
 */
function focusFallback(): void {
  const under = openTrap();
  if (!under) {
    focusMainContent({ preventScroll: true });
    return;
  }
  const target = under.hasAttribute('tabindex') ? under : (focusables(under)[0] ?? under);
  target.focus({ preventScroll: true });
}

/**
 * Put focus back on `element` when a dialog closes (WCAG 2.4.3). If it is already gone (the row
 * that opened it was deleted), or was <body> (the dialog opened while focus was nowhere: a link
 * in the address, a timer), focus goes to the dialog under it or the main content, never to
 * <body>; and if the page removes it a moment later (the list refetched after a cancel or delete)
 * the same happens then (review of #354, round 3). Never with a scroll: the page stays where the
 * reader left it (round 4; Safari jumped back to the heading).
 */
function restoreFocus(element: HTMLElement | null): void {
  const noOpener =
    !element?.isConnected ||
    element === document.body ||
    element === document.documentElement ||
    typeof element.focus !== 'function';
  if (noOpener) {
    // Another dialog closing in the same update may have put focus somewhere already.
    if (focusLost()) focusFallback();
    return;
  }
  element.focus({ preventScroll: true });
  // Not focusable after all (hidden, inert): treat it as gone.
  if (document.activeElement !== element) {
    if (focusLost()) focusFallback();
    return;
  }
  if (typeof MutationObserver === 'undefined') return;
  const observer = new MutationObserver(() => {
    if (element.isConnected) return;
    stop();
    if (focusLost()) focusFallback();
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
    trapStack.push({ token, container });
    const previouslyFocused = openerNow();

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
      if (trapStack[trapStack.length - 1]?.token !== token || !container) return;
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
      const index = trapStack.findIndex((entry) => entry.token === token);
      if (index !== -1) trapStack.splice(index, 1);
      if (lockScroll) {
        scrollLocks -= 1;
        if (scrollLocks === 0) document.body.style.overflow = previousOverflow;
      }
      restoreFocus(previouslyFocused);
    };
  }, [containerRef, initialFocusRef, lockScroll]);
}
