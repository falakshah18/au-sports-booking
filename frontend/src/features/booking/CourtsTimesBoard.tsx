import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { slotKey } from './bookingUtils';
import { CourtCapacity } from './CourtCard';
import { SlotCell } from './SlotCell';

export interface CourtsTimesBoardProps {
  courts: CourtSlots[];
  sportName: string;
  showEarlier: boolean;
  onToggleEarlier: () => void;
  selectedKey: string | null;
  highlightKey: string | null;
  onPick: (court: CourtSlots, slot: Slot) => void;
}

/**
 * Desktop board (SD01): courts as rows, times as columns, one SlotButton per cell. Columns where
 * every court's time is over are folded behind "Earlier".
 */
export function CourtsTimesBoard({
  courts,
  sportName,
  showEarlier,
  onToggleEarlier,
  selectedKey,
  highlightKey,
  onPick,
}: CourtsTimesBoardProps) {
  const starts = [
    ...new Map(courts.flatMap((c) => c.slots).map((s) => [Date.parse(s.start), s.start])),
  ]
    .sort(([a], [b]) => a - b)
    .map(([, start]) => start);

  const byKey = new Map(
    courts.flatMap((court) =>
      court.slots.map((slot) => [slotKey(court.venue_id, slot.start), slot] as const),
    ),
  );

  const isPastColumn = (start: string) =>
    courts.every((court) => {
      const slot = byKey.get(slotKey(court.venue_id, start));
      return !slot || slot.state === 'past';
    });

  const pastCount = starts.filter(isPastColumn).length;
  const columns = showEarlier ? starts : starts.filter((start) => !isPastColumn(start));

  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white">
      <table className="w-full border-collapse">
        <caption className="sr-only">
          {sportName}: courts and times. Each cell says how many spots are left.
        </caption>
        <thead>
          <tr className="bg-offwhite">
            <th
              scope="col"
              className="sticky left-0 z-10 w-28 bg-offwhite px-2 py-1.5 text-left font-semibold"
            >
              <span className="sr-only">Court</span>
              {pastCount > 0 && (
                <button
                  type="button"
                  aria-expanded={showEarlier}
                  onClick={onToggleEarlier}
                  className="inline-flex min-h-11 items-center gap-0.5 rounded-lg px-1 text-sm font-semibold whitespace-nowrap text-au-red hover:underline"
                >
                  {showEarlier ? (
                    <>
                      Hide earlier
                      <ChevronRight aria-hidden="true" size={16} strokeWidth={2} />
                    </>
                  ) : (
                    <>
                      <ChevronLeft aria-hidden="true" size={16} strokeWidth={2} />
                      Earlier
                      <span className="sr-only"> times ({pastCount})</span>
                    </>
                  )}
                </button>
              )}
            </th>
            {columns.map((start) => (
              <th
                key={start}
                scope="col"
                className="px-1 py-3 text-center text-[0.9375rem] font-semibold whitespace-nowrap text-charcoal tabular-nums"
              >
                {formatTime(start)}
              </th>
            ))}
            {columns.length === 0 && (
              <th scope="col" className="px-3 py-3 text-left font-semibold text-slate">
                Times
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {courts.map((court) => (
            <tr key={court.venue_id} className="border-t border-line">
              <th
                scope="row"
                className="sticky left-0 z-10 bg-white px-3 py-2 text-left align-middle font-normal"
              >
                <span className="block text-lg font-bold text-ink">{court.name}</span>
                <span className="text-sm">
                  <CourtCapacity capacity={court.capacity} size={15} />
                </span>
              </th>
              {columns.map((start) => {
                const key = slotKey(court.venue_id, start);
                const slot = byKey.get(key);
                return (
                  <td key={start} className="min-w-[6.25rem] p-1 align-middle">
                    {slot ? (
                      <SlotCell
                        court={court}
                        slot={slot}
                        selected={key === selectedKey}
                        highlighted={key === highlightKey}
                        onPick={onPick}
                      />
                    ) : (
                      <span className="sr-only">No time</span>
                    )}
                  </td>
                );
              })}
              {columns.length === 0 && (
                <td className="px-3 py-4 text-[0.9375rem] text-slate">No more times today.</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
