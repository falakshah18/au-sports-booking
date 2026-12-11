import { useCallback } from 'react';
import { SlotButton } from '@/components/ui';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/time';

export interface SlotCellProps {
  court: CourtSlots;
  slot: Slot;
  /** The confirm sheet is open for this slot. */
  selected: boolean;
  /** Opened from an Invite friends link: ring + scrolled into view. */
  highlighted: boolean;
  onPick: (court: CourtSlots, slot: Slot) => void;
}

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** One slot (SlotButton) with the deep-link highlight. Used by court cards and the board. */
export function SlotCell({ court, slot, selected, highlighted, onPick }: SlotCellProps) {
  const scrollIntoView = useCallback((element: HTMLDivElement | null) => {
    element?.scrollIntoView?.({
      block: 'center',
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, []);

  return (
    <div
      ref={highlighted ? scrollIntoView : undefined}
      data-highlighted={highlighted || undefined}
      className={cn(
        'rounded-lg',
        highlighted && 'ring-4 ring-gold ring-offset-2 ring-offset-white',
      )}
    >
      <SlotButton
        state={slot.state}
        selected={selected}
        time={formatTime(slot.start)}
        capacity={slot.capacity}
        spotsLeft={slot.spots_left}
        blockReason={slot.block_reason}
        contextLabel={court.name}
        onClick={() => onPick(court, slot)}
      />
    </div>
  );
}
