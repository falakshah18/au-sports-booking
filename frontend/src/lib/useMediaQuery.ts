import { useCallback, useSyncExternalStore } from 'react';

/** Tailwind `lg` — staff sidebar layout, Today board, ID checks list + review panel. */
export const DESKTOP_QUERY = '(min-width: 1024px)';
/** Tailwind `xl` — room for the Today roster panel next to the board. */
export const WIDE_QUERY = '(min-width: 1280px)';

function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/**
 * `true` while the CSS media query matches. Without `matchMedia` (jsdom, very old browsers) it
 * answers `false`, i.e. the phone layout. Use it only where the layouts differ in behaviour
 * (side panel vs bottom sheet); plain styling belongs in Tailwind breakpoints.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!hasMatchMedia()) return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => hasMatchMedia() && window.matchMedia(query).matches,
    () => false,
  );
}
