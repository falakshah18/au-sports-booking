import { useCallback, useContext, useId } from 'react';
import { SlotButton } from '@/components/ui';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/time';
import { slotKey } from './bookingUtils';
import { SlotsReadOnlyContext } from './slotsReadOnly';

export interface SlotCellProps {
  court: CourtSlots;
  slot: Slot;
  /** The confirm sheet is open for this slot. */
  selected: boolean;
  /** Opened from an Invite friends link: ring + scrolled into view. */
  highlighted: boolean;
  onPick: (court: CourtSlots, slot: Slot) => void;
  /** Hide the time (the board's column head shows it). */
  hideTime?: boolean;
  /** Roving tabindex (CourtsTimesBoard): 0 for the board's one tab stop, -1 for the others. */
  tabIndex?: number;
  onFocus?: () => void;
}

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** One slot of the courts × times board (SlotButton) with the Invite friends link highlight. */
export function SlotCell({
  court,
  slot,
  selected,
  highlighted,
  onPick,
  hideTime = false,
  tabIndex,
  onFocus,
}: SlotCellProps) {
  const noteId = useId();
  const readOnly = useContext(SlotsReadOnlyContext);
  // Scroll the linked slot into view and focus it (never books anything). Full or closed slots
  // take focus too (aria-disabled), and say why; the notice above the grid explains them.
  const reveal = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    element.scrollIntoView?.({
      block: 'center',
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    element.querySelector('button')?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={highlighted ? reveal : undefined}
      data-highlighted={highlighted || undefined}
      data-slot-key={slotKey(court.venue_id, slot.start)}
      className={cn(
        // Focused, it is drawn over the board's pinned court names (`sticky z-10`), so the first
        // hour's focus ring is not cut off by them (review of #354).
        'relative rounded-au has-[:focus-visible]:z-20',
        highlighted && 'ring-4 ring-gold ring-offset-2 ring-offset-white',
      )}
    >
      <SlotButton
        state={slot.state}
        selected={selected}
        time={formatTime(slot.start)}
        blockReason={slot.block_reason}
        contextLabel={court.name}
        hideTime={hideTime}
        tabIndex={tabIndex}
        onFocus={onFocus}
        aria-describedby={highlighted ? noteId : undefined}
        {...(readOnly ? { disabled: true } : {})}
        onClick={() => onPick(court, slot)}
      />
      {highlighted && (
        <span id={noteId} className="sr-only">
          The time from your link
        </span>
      )}
    </div>
  );
}
