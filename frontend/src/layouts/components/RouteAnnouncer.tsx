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
 * Tells screen-reader users the page changed (WCAG 4.1.3, 2.4.3). After a navigation to a
 * different path it waits for the new page to render, then announces its `<h1>` (or the route
 * title) in a polite live region and moves focus to that heading (or `<main>`), so the next Tab
 * starts in the new page. Not on first load, not on a query-only change or the same path, and
 * only the last of several quick navigations. Page-owned focus inside `<main>` is left alone.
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
    const timer = window.setTimeout(() => {
      const main = document.getElementById('main');
      const heading = main?.querySelector('h1') ?? null;
      const text = ((heading && readable(heading)) || titleRef.current || '').slice(0, MAX_LENGTH);
      if (text) setMessage(text);
      const active = document.activeElement;
      if (main && active && active !== main && main.contains(active)) return;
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
