import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { focusMainContent } from './useFocusTrap';

/** Where focus goes when a part that had it leaves the page. Read when focus moves, not before. */
export type FocusTarget = () => HTMLElement | null | undefined;

/** Focus is nowhere: on <body>, as after the focused node left the page. */
export const lostFocus = (active: Element | null = document.activeElement) =>
  !active || active === document.body;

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
      element.removeEventListener('blur', left);
      document.removeEventListener('focusin', elsewhere, true);
    };
    // Another window or app takes focus: blur fires, but focus is back here on return.
    const left = () => {
      if (document.activeElement !== element) giveBack();
    };
    const elsewhere = (event: FocusEvent) => {
      if (event.target !== element) giveBack();
    };
    element.addEventListener('blur', left);
    document.addEventListener('focusin', elsewhere, true);
  }
  element.focus();
}

/**
 * Hand focus on from a part that had it and is leaving the page: to `target`, else the page's
 * main content (its h1), never <body> (WCAG 2.4.3; review of #354). Waits a microtask, so what
 * replaces the part is in the page by then; focus somewhere else by then stays there. `page` is
 * the address (path) the part was on: once it has changed, the next page is showing and focus
 * there is the router's (focusing its h1 undid the scroll Back had put back).
 */
export function handFocusOn(target?: FocusTarget, page?: string): void {
  queueMicrotask(() => {
    if (page !== undefined && window.location.pathname !== page) return;
    const now = document.activeElement;
    if (!lostFocus(now) && now?.isConnected) return;
    const element = target?.();
    if (element?.isConnected) focusForNow(element);
    // No target, or one that would not take focus (hidden, inert): the page heading.
    if (!element || document.activeElement !== element) focusMainContent();
  });
}

/**
 * The one focus hand-off of Try again (TryAgainButton) and of any part that can go away while it
 * has focus (KeepFocus): when `node` leaves the page with focus inside it, or with focus on <body>
 * while `lostWith()` says the loss is its doing (a Try again tapped from <body> that worked),
 * focus moves on (handFocusOn), on the same page only. Runs as a layout cleanup, before the node
 * leaves, so it can still see where focus is. `handOn()` does the same move on demand.
 */
export function useHandFocusOn<T extends HTMLElement>(
  focusTarget?: FocusTarget,
  lostWith?: () => boolean,
): { node: RefObject<T | null>; handOn: () => void } {
  const node = useRef<T>(null);
  const latest = useRef({ focusTarget, lostWith, page: window.location.pathname });
  useEffect(() => {
    latest.current = { focusTarget, lostWith, page: window.location.pathname };
  });
  const handOn = () => handFocusOn(() => latest.current.focusTarget?.(), latest.current.page);
  useLayoutEffect(() => {
    const element = node.current;
    return () => {
      const active = document.activeElement;
      const inside = Boolean(element && active && element.contains(active));
      const lost = lostFocus(active) && Boolean(latest.current.lostWith?.());
      if (inside || lost) handFocusOn(() => latest.current.focusTarget?.(), latest.current.page);
    };
  }, []);
  return { node, handOn };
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
