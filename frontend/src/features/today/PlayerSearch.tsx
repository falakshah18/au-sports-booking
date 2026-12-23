import { Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { controlClasses } from '@/components/ui';
import type { RosterCourt } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTimeShort } from '@/lib/time';
import { courtLabel, playerName, type SelectedSlot } from './boardModel';

export interface PlayerSearchProps {
  courts: RosterCourt[];
  /** `from`: the search box, where focus is when the roster that opens closes again. */
  onPick: (slot: SelectedSlot, from: HTMLInputElement | null) => void;
}

/** "Find a student by name" (AD02): lists today's matching players; picking one opens that roster. */
export function PlayerSearch({ courts, onPick }: PlayerSearchProps) {
  const [query, setQuery] = useState('');
  const resultsId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const searching = q.length >= 2;
  const matches = searching
    ? courts
        .flatMap((court) =>
          court.slots.flatMap((slot) =>
            slot.players
              .filter(
                (p) => playerName(p).toLowerCase().includes(q) || p.email.toLowerCase().includes(q),
              )
              .map((player) => ({ court, slot, player })),
          ),
        )
        .slice(0, 8)
    : [];

  return (
    <div className="relative w-full sm:w-72 lg:w-80">
      <Search
        aria-hidden="true"
        size={20}
        strokeWidth={2}
        className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate"
      />
      <input
        ref={inputRef}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setQuery('');
        }}
        aria-label="Find a student by name"
        aria-controls={searching ? resultsId : undefined}
        placeholder="Find a student by name"
        className={cn(controlClasses, 'min-h-12 pl-11')}
      />
      {searching && (
        <div
          id={resultsId}
          className="absolute top-full right-0 z-20 mt-1 w-full overflow-hidden rounded-au border border-line bg-white shadow-lg"
        >
          <p role="status" className="sr-only">
            {matches.length === 0 ? 'No players found' : `${matches.length} found`}
          </p>
          {matches.length === 0 ? (
            <p className="px-4 py-3 text-[0.9375rem] text-slate">
              No one called &ldquo;{query.trim()}&rdquo; is booked today.
            </p>
          ) : (
            <ul aria-label="Players found today">
              {matches.map(({ court, slot, player }) => (
                <li key={player.booking_id} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    onClick={(event) => {
                      // The results close when one is picked (review of #354, round 3): focus
                      // goes back to the search box first, never to <body> (and a roster sheet
                      // opened from here returns there when it closes).
                      const active = document.activeElement;
                      if (!active || active === document.body || active === event.currentTarget) {
                        inputRef.current?.focus();
                      }
                      onPick({ venueId: court.venue_id, start: slot.start }, inputRef.current);
                      setQuery('');
                    }}
                    className="flex w-full flex-col items-start px-4 py-2.5 text-left hover:bg-paper"
                  >
                    <span className="font-semibold text-ink">
                      {playerName(player)}
                      {player.booked_by_staff && (
                        <>
                          {' '}
                          <StaffBookingTag className="align-middle" />
                        </>
                      )}
                    </span>
                    <span className="text-sm text-slate">
                      {courtLabel(court)} · {formatTimeShort(slot.start)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
