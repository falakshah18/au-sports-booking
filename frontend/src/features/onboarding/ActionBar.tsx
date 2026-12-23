import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ActionBarProps {
  /** The screen's one main button. */
  children: ReactNode;
  /** Small line under the button ("Usually approved within a few working days"). */
  note?: ReactNode;
}

/**
 * White bar pinned to the bottom of the screen holding the page's one main action (S02-S04,
 * S11, S13). Renders a spacer first so the end of the page can scroll clear of the bar.
 *
 * Raters, 22 Dec 2026: the bar hid the errors above it (focus moved, the page did not scroll) and
 * took most of a short screen. Now the spacer and the page's scroll padding follow the bar's real
 * height (it grows with large text), so anything scrolled into view lands above it; and on
 * screens under 500px tall (a phone held sideways, 400% zoom) the bar is part of the page instead
 * of fixed, without the note.
 */
export function ActionBar({ children, note }: ActionBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const apply = () => {
      const fixed = getComputedStyle(bar).position === 'fixed';
      const next = fixed ? Math.ceil(bar.getBoundingClientRect().height) : 0;
      setHeight(next);
      // Scrolling an error or a focused control into view keeps it clear of this bar (the sticky
      // header at the top is covered by the base scroll-padding-top).
      root.style.scrollPaddingBottom = next ? `${next + 16}px` : '';
    };
    apply();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
    observer?.observe(bar);
    window.addEventListener('resize', apply);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', apply);
      root.style.scrollPaddingBottom = '';
    };
  }, []);

  return (
    <>
      <div
        aria-hidden="true"
        data-action-bar-spacer=""
        className={cn(
          height === null && (note ? 'h-32' : 'h-24'),
          '[@media(max-height:500px)]:hidden',
        )}
        style={height === null ? undefined : { height }}
      />
      <div
        ref={barRef}
        className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white [@media(max-height:500px)]:static [@media(max-height:500px)]:mt-6 [@media(max-height:500px)]:border-t-0 [@media(max-height:500px)]:bg-transparent"
      >
        <div className="mx-auto max-w-xl px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] [@media(max-height:500px)]:px-0">
          {children}
          {note && (
            <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[0.9375rem] text-slate [@media(max-height:500px)]:hidden">
              {note}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
