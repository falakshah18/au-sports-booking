import { useSyncExternalStore } from 'react';

/* ───────────────────────────── Server-anchored clock ───────────────────────────── */

const TICK_MS = 15_000;
let deviceNow = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  deviceNow = Date.now();
  listeners.forEach((listener) => listener());
}

function subscribeClock(listener: () => void) {
  listeners.add(listener);
  deviceNow = Date.now();
  timer ??= setInterval(tick, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const clockSnapshot = () => deviceNow;

/**
 * The server's "now" in ms: `server_time` from the last response plus the time elapsed since it
 * arrived (`receivedAt` = the query's `dataUpdatedAt`). The device clock only measures elapsed
 * time, so a wrong phone clock never changes what is bookable. Re-renders every 15 s.
 */
export function useServerNow(
  serverTime: string | undefined,
  receivedAt: number,
): number | undefined {
  const now = useSyncExternalStore(subscribeClock, clockSnapshot, clockSnapshot);
  if (!serverTime) return undefined;
  // `receivedAt` 0 means "not received": TanStack Query's dataUpdatedAt for placeholder data (the
  // previous grid on screen while the next one loads). Use its server time as sent.
  if (receivedAt <= 0) return Date.parse(serverTime);
  return Date.parse(serverTime) + Math.max(0, now - receivedAt);
}

/* ───────────────────────────── Desktop breakpoint ───────────────────────────── */

const DESKTOP_QUERY = '(min-width: 1024px)';

function subscribeMedia(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mql = window.matchMedia(DESKTOP_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

function mediaSnapshot() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(DESKTOP_QUERY).matches
  );
}

/**
 * True at >= 1024px (desktop board + right rail, SD01); false on phones and tablets (court cards,
 * S05). Only one layout is rendered so each slot exists once in the DOM.
 */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeMedia, mediaSnapshot, () => false);
}

// 640px, not 768: a Galaxy Tab S4 held upright is 712px wide (raters, 22 Dec 2026).
const TABLET_QUERY = '(min-width: 640px)';

function subscribeTablet(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mql = window.matchMedia(TABLET_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

function tabletSnapshot() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(TABLET_QUERY).matches
  );
}

/**
 * True at >= 640px: tablets (and desktops) show the day's bookings and the colour key; phones
 * write the state in every cell and have My bookings one tab away. Rendered only when it shows,
 * so a phone's page has one list of bookings, not a hidden second one.
 */
export function useIsTabletUp(): boolean {
  return useSyncExternalStore(subscribeTablet, tabletSnapshot, () => false);
}
