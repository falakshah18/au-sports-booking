import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { hourParts, slotKey } from './bookingUtils';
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
 * Desktop board (SD01), in AU Native (SPEC §4.5 option 1): courts as rows, hours as Playfair
 * column heads, one SlotButton per cell with the state in words, an ink top rule on white.
 * Columns where every court's time is over are folded behind "Earlier".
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
    <div className="overflow-x-auto border-t border-ink bg-white">
      <table className="w-full border-collapse">
        <caption className="sr-only">
          {sportName}: courts and times. Each cell says if the court is free.
        </caption>
        <thead>
          <tr className="border-b border-line">
            <th
              scope="col"
              className="sticky left-0 z-10 w-24 bg-white px-2 py-1.5 text-left font-semibold"
            >
              <span className="sr-only">Court</span>
              {pastCount > 0 && (
                <button
                  type="button"
                  aria-expanded={showEarlier}
                  onClick={onToggleEarlier}
                  className="inline-flex min-h-11 items-center gap-0.5 rounded-au px-1 text-sm font-semibold whitespace-nowrap text-au-red hover:underline"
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
            {columns.map((start) => {
              const { clock, period } = hourParts(start);
              return (
                <th
                  key={start}
                  scope="col"
                  aria-label={formatTime(start)}
                  className="px-1 py-3 text-center whitespace-nowrap"
                >
                  <span className="font-display text-[1.1875rem] leading-none font-semibold text-ink">
                    {clock}
                  </span>
                  <span className="ml-0.5 text-xs font-semibold tracking-[0.04em] text-slate">
                    {period}
                  </span>
                </th>
              );
            })}
            {columns.length === 0 && (
              <th scope="col" className="px-3 py-3 text-left font-semibold text-slate">
                Times
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {courts.map((court) => (
            <tr key={court.venue_id} className="border-b border-line">
              <th
                scope="row"
                className="sticky left-0 z-10 bg-white px-3 py-2 text-left align-middle font-normal"
              >
                <span className="block text-[0.9375rem] font-semibold text-ink">{court.name}</span>
              </th>
              {columns.map((start) => {
                const key = slotKey(court.venue_id, start);
                const slot = byKey.get(key);
                return (
                  <td key={start} className="min-w-20 px-[2.5px] py-[2.5px] align-middle">
                    {slot ? (
                      <SlotCell
                        court={court}
                        slot={slot}
                        selected={key === selectedKey}
                        highlighted={key === highlightKey}
                        onPick={onPick}
                        hideTime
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
