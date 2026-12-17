import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId } from 'react';
import { Card } from '@/components/ui';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { slotKey } from './bookingUtils';
import { SlotCell } from './SlotCell';

export interface CourtCardProps {
  court: CourtSlots;
  showEarlier: boolean;
  onToggleEarlier: () => void;
  selectedKey: string | null;
  highlightKey: string | null;
  onPick: (court: CourtSlots, slot: Slot) => void;
}

/** Mobile court card (S05): court name and a 3-column grid of times; past times folded. */
export function CourtCard({
  court,
  showEarlier,
  onToggleEarlier,
  selectedKey,
  highlightKey,
  onPick,
}: CourtCardProps) {
  const headingId = useId();
  const listId = useId();
  const pastCount = court.slots.filter((slot) => slot.state === 'past').length;
  const visible = showEarlier ? court.slots : court.slots.filter((slot) => slot.state !== 'past');
  const ToggleIcon = showEarlier ? ChevronDown : ChevronUp;

  return (
    <Card as="section" aria-labelledby={headingId} padding="md">
      <h2 id={headingId} className="text-xl font-bold text-ink">
        {court.name}
      </h2>

      {pastCount > 0 && (
        <button
          type="button"
          aria-expanded={showEarlier}
          aria-controls={listId}
          onClick={onToggleEarlier}
          className="-ml-1 mt-1 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 font-semibold text-au-red hover:underline"
        >
          <ToggleIcon aria-hidden="true" size={20} strokeWidth={2} />
          {showEarlier ? 'Hide earlier times' : `Show earlier times (${pastCount})`}
        </button>
      )}

      {visible.length > 0 ? (
        <ul
          id={listId}
          aria-label={`Times for ${court.name}`}
          className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6"
        >
          {visible.map((slot) => {
            const key = slotKey(court.venue_id, slot.start);
            return (
              <li key={key}>
                <SlotCell
                  court={court}
                  slot={slot}
                  selected={key === selectedKey}
                  highlighted={key === highlightKey}
                  onPick={onPick}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p id={listId} className="mt-3 text-[0.9375rem] text-slate">
          No more times today.
        </p>
      )}
    </Card>
  );
}
