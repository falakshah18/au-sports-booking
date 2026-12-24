import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useRouteHandle } from '../routeHandle';

/** Wait for a lazy page to render its heading; also collapses rapid navigations into one. */
const SETTLE_MS = 150;
const MAX_LENGTH = 200;

/**
 * The heading's words as a screen reader says them: a `<br>` is a space ("Book a court on
 * campus.", not "courton"), and runs of white space are one space. `innerText` would do this, but
 * it forces a layout and jsdom has none.
 */
function readable(element: Element): string {
  let text = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    else if (node.nodeName === 'BR') text += ' ';
    else node.childNodes.forEach(walk);
  };
  walk(element);
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * May the new page take focus? Only if nothing else has taken it since the navigation: focus is
 * still where it was as the page came in (the link or tab followed), on `<main>` itself, or
 * nowhere (`<body>`, or an element that has left the page). Focus the page put inside `<main>`,
 * and focus the student moved meanwhile (Tab to the toast's Undo), stay where they are; so does
 * focus while a dialog is open, which is never moved behind it. A sheet opened before the page
 * settled lost what the student typed: the heading behind it took the keys (24 Dec 2026).
 */
function mayTakeFocus(main: HTMLElement | null, focusedOnArrival: Element | null): boolean {
  // Sheets and dialogs are portalled into <body>, outside <main>; each is marked aria-modal.
  if (document.querySelector('[aria-modal="true"]')) return false;
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected || active === main) return true;
  if (main?.contains(active)) return false;
  return active === focusedOnArrival;
}

/**
 * Tells screen-reader users the page changed (WCAG 4.1.3, 2.4.3). After a navigation to a
 * different path it waits for the new page to render, then announces its `<h1>` (or the route
 * title) in a polite live region and moves focus to that heading (or `<main>`), so the next Tab
 * starts in the new page. Not on first load, not on a query-only change or the same path, and
 * only the last of several quick navigations. Focus something else took meanwhile (the page, the
 * student, an open sheet) is left alone (`mayTakeFocus`).
 * The focused heading draws no ring (index.css): it is a starting point, not a control.
 */
export function RouteAnnouncer() {
  const { pathname } = useLocation();
  const { title } = useRouteHandle();
  const [message, setMessage] = useState('');
  const previous = useRef(pathname);
  const titleRef = useRef(title);
  useEffect(() => {
    titleRef.current = title;
  });

  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    // Where focus is as the new page comes in: the link or tab followed, or nowhere.
    const focusedOnArrival = document.activeElement;
    const timer = window.setTimeout(() => {
      const main = document.getElementById('main');
      const heading = main?.querySelector('h1') ?? null;
      const text = ((heading && readable(heading)) || titleRef.current || '').slice(0, MAX_LENGTH);
      if (text) setMessage(text);
      if (!mayTakeFocus(main, focusedOnArrival)) return;
      const target = heading ?? main;
      if (!target) return;
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="route-announcer"
      className="sr-only"
    >
      {message}
    </div>
  );
}
