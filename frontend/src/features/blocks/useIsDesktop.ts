import { useSyncExternalStore } from 'react';

/** Same breakpoint as the staff layout's sidebar (lg = 1024px). */
const QUERY = '(min-width: 1024px)';

function subscribe(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function snapshot() {
  // No matchMedia (jsdom, very old browsers): treat as desktop.
  return typeof window.matchMedia !== 'function' || window.matchMedia(QUERY).matches;
}

/** Desktop (side panel) vs phone (3-step wizard) for the New block flow. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true);
}
