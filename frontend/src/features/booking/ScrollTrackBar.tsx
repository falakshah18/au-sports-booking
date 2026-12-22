import { cn } from '@/lib/cn';
import type { ScrollTrack } from './useScrollMore';

/**
 * A slim track under a sideways row: the AU Red bar is the part in view and slides as the row
 * scrolls, so "there's more to the right" is visible without covering any tile or slot.
 * Decorative: the row itself is scrollable by touch, trackpad and keyboard.
 */
export function ScrollTrackBar({ track, className }: { track: ScrollTrack; className?: string }) {
  if (!track.overflow) return null;
  const width = Math.max(track.size * 100, 12);
  return (
    <div
      aria-hidden="true"
      className={cn(
        'relative mx-auto h-[3px] w-24 overflow-hidden rounded-full bg-line',
        className,
      )}
    >
      <div
        className="absolute inset-y-0 rounded-full bg-au-red transition-[left] duration-75"
        style={{ width: `${width}%`, left: `${track.progress * (100 - width)}%` }}
      />
    </div>
  );
}
