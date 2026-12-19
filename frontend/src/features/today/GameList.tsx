import { Ban, ChevronRight } from 'lucide-react';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { EmptyState, Tag } from '@/components/ui';
import type { RosterCourt, RosterSlot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTimeShort } from '@/lib/time';
import {
  booker,
  cellKind,
  courtLabel,
  lowerFirstChar,
  OUTSIDE_HOURS_LABEL,
  playerName,
  type BoardColumn,
  type SelectedSlot,
} from './boardModel';

export interface GameListProps {
  courts: RosterCourt[];
  /** The hours to list (one for Now / Next, several for Later). */
  columns: BoardColumn[];
  /** Show an hour heading above each group (Later tab). */
  showHourHeadings: boolean;
  emptyText: string;
  onSelect: (slot: SelectedSlot) => void;
}

const ts = (iso: string) => Date.parse(iso);

/** Mobile Today (AM02, AM12): one card per court for the chosen hour; tapping opens the booking. */
export function GameList({
  courts,
  columns,
  showHourHeadings,
  emptyText,
  onSelect,
}: GameListProps) {
  if (columns.length === 0) {
    return <EmptyState title={emptyText} className="py-8" />;
  }
  return (
    <div className="flex flex-col gap-6">
      {columns.map((column) => (
        <section key={column.start} aria-label={showHourHeadings ? undefined : 'Games'}>
          {showHourHeadings && (
            <h2 className="mb-2 text-sm font-bold tracking-wider text-slate uppercase">
              {formatTimeShort(column.start)}
            </h2>
          )}
          <ul className="flex flex-col gap-3">
            {courts.map((court) => {
              const slot = court.slots.find((s) => ts(s.start) === ts(column.start));
              if (!slot) return null;
              return (
                <GameCard
                  key={court.venue_id}
                  court={court}
                  slot={slot}
                  onSelect={() => onSelect({ venueId: court.venue_id, start: slot.start })}
                />
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function GameCard({
  court,
  slot,
  onSelect,
}: {
  court: RosterCourt;
  slot: RosterSlot;
  onSelect: () => void;
}) {
  const kind = cellKind(slot);
  const who = booker(slot);

  if (kind === 'closed') {
    return (
      <li className="flex min-h-16 flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-blocked-line bg-blocked px-4 py-3">
        <span className="text-lg font-bold text-ink">{courtLabel(court)}</span>
        <Tag icon={Ban}>Closed · {lowerFirstChar(slot.block_reason ?? '')}</Tag>
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'flex w-full items-center gap-2 rounded-xl border px-4 py-4 text-left transition-colors hover:border-line-strong',
          who ? 'border-line bg-white' : 'border-green-line bg-green-tint',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-ink">{courtLabel(court)}</span>
          <span
            className={cn(
              'block text-[0.9375rem]',
              who ? 'text-charcoal' : 'font-semibold text-green',
            )}
          >
            {who ? `Booked by ${playerName(who)}` : 'Free'}
            {who?.booked_by_staff && (
              <>
                {' '}
                <StaffBookingTag className="align-middle" />
              </>
            )}
          </span>
          {slot.outside_hours && (
            <span className="block text-[0.9375rem] font-semibold text-slate">
              {OUTSIDE_HOURS_LABEL}
            </span>
          )}
        </span>
        <ChevronRight
          aria-hidden="true"
          size={20}
          strokeWidth={2}
          className="shrink-0 text-slate"
        />
      </button>
    </li>
  );
}
