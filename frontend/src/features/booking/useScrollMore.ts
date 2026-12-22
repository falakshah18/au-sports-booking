import { useEffect, useState, type RefObject } from 'react';

export interface ScrollTrack {
  /** The row is wider than the screen: show the track. */
  overflow: boolean;
  /** Share of the row in view, 0–1 (the bar's width). */
  size: number;
  /** How far it has scrolled, 0–1 (the bar's position). */
  progress: number;
}

/**
 * Where a sideways-scrolling row is: drives the slim scroll track under the sport tiles and the
 * courts × times board, which shows there is more to swipe to without covering anything.
 * `deps` are whatever changes the row's width (the number of tiles or columns).
 */
export function useScrollTrack(ref: RefObject<HTMLElement | null>, deps: unknown[]): ScrollTrack {
  const [track, setTrack] = useState<ScrollTrack>({ overflow: false, size: 1, progress: 0 });
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const update = () => {
      const max = row.scrollWidth - row.clientWidth;
      setTrack({
        overflow: max > 4,
        size: row.scrollWidth > 0 ? Math.min(1, row.clientWidth / row.scrollWidth) : 1,
        progress: max > 0 ? Math.min(1, Math.max(0, row.scrollLeft / max)) : 0,
      });
    };
    update();
    row.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(row);
    return () => {
      row.removeEventListener('scroll', update);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return track;
}
