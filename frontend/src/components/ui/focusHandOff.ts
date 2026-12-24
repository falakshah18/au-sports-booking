import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { focusMainContent } from './useFocusTrap';

/** Where focus goes when a part that had it leaves the page. Read when focus moves, not before. */
export type FocusTarget = () => HTMLElement | null | undefined;

const lostFocus = (active: Element | null) => !active || active === document.body;

/**
 * Focus `element`. One that was not focusable is so only until focus leaves it: a table or list
 * made focusable for good caught every later click inside it, and the next Tab went back to its
 * start (review of #354, round 5). No blur fires on a focused node that is removed (Chrome,
 * Firefox, jsdom), so the lent tabindex also goes the next time focus lands anywhere else.
 */
function focusForNow(element: HTMLElement): void {
  if (!element.hasAttribute('tabindex')) {
    element.setAttribute('tabindex', '-1');
    const giveBack = () => {
      element.removeAttribute('tabindex');
      element.removeEventListener('blur', giveBack);
      document.removeEventListener('focusin', elsewhere, true);
    };
    const elsewhere = (event: FocusEvent) => {
      if (event.target !== element) giveBack();
    };
    element.addEventListener('blur', giveBack);
    document.addEventListener('focusin', elsewhere, true);
  }
  element.focus();
}

/**
 * Hand focus on from a part that had it and is leaving the page: to `target`, else the page's
 * main content (its h1), never <body> (WCAG 2.4.3; review of #354). Waits a microtask, so what
 * replaces the part is in the page by then; focus somewhere else by then stays there.
 */
export function handFocusOn(target?: FocusTarget): void {
  queueMicrotask(() => {
    const now = document.activeElement;
    if (!lostFocus(now) && now?.isConnected) return;
    const element = target?.();
    if (element?.isConnected) focusForNow(element);
    else focusMainContent();
  });
}

/**
 * The one focus hand-off of Try again (TryAgainButton) and of any part that can go away while it
 * has focus (KeepFocus): when the node this returns a ref for leaves the page with focus inside
 * it, or with focus on <body> while `lostWith()` says the loss is its doing (a tap that does not
 * focus buttons), focus moves on (handFocusOn). Runs as a layout cleanup, before the node leaves,
 * so it can still see where focus is.
 */
export function useHandFocusOn<T extends HTMLElement>(
  focusTarget?: FocusTarget,
  lostWith?: () => boolean,
): RefObject<T | null> {
  const node = useRef<T>(null);
  const latest = useRef({ focusTarget, lostWith });
  useEffect(() => {
    latest.current = { focusTarget, lostWith };
  });
  useLayoutEffect(() => {
    const element = node.current;
    return () => {
      const active = document.activeElement;
      const inside = Boolean(element && active && element.contains(active));
      const lost = lostFocus(active) && Boolean(latest.current.lostWith?.());
      if (inside || lost) handFocusOn(() => latest.current.focusTarget?.());
    };
  }, []);
  return node;
}

/**
 * A control that had keyboard focus is going away (a banner's Reload or Dismiss): put focus on
 * the page heading now, before it goes, instead of letting it fall to <body> (WCAG 2.4.3; review
 * of #354, 24 Dec 2026). Focus the person moved elsewhere meanwhile stays where it is.
 */
export function keepFocusOnPage(
  leaving: Element | null | undefined,
  heading: HTMLElement | null,
): void {
  const focused = document.activeElement;
  if (lostFocus(focused) || leaving?.contains(focused)) heading?.focus();
}
