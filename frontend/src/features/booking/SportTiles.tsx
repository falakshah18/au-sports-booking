import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { SportMark } from '@/components/brand/SportMark';
import { SportPhoto } from '@/components/brand/SportPhoto';
import { sportMeta } from '@/components/brand/sportMeta';
import { Skeleton } from '@/components/ui';
import { getSlots, queryKeys, useSlotSummary } from '@/lib/api';
import type { BookableSport, IsoDate } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { courtHoursFree } from './bookingUtils';
import { ScrollTrackBar } from './ScrollTrackBar';
import { useScrollTrack } from './useScrollMore';

export interface SportTilesProps {
  sports: BookableSport[];
  selectedId: number | undefined;
  onSelect: (sportId: number) => void;
  /** The day on screen (undefined: today), for the "10 free" count under each tile. */
  date: IsoDate | undefined;
  loading?: boolean;
}

/**
 * The free count of every sport for one day: ONE `GET /slots/summary` for all the tiles (it was
 * one `GET /slots` per sport, ten requests on every visit and change of day). The selected
 * sport's tile reads its grid instead, which the Book page polls every 15 s (`useSlots`; this
 * observer never fetches), so it always agrees with the board below it.
 */
function useFreeCounts(selectedId: number | undefined, date: IsoDate | undefined) {
  const summary = useSlotSummary(date);
  const selectedGrid = useQuery({
    queryKey: queryKeys.slots.grid(selectedId, date),
    queryFn: ({ signal }) => getSlots(selectedId!, date, { signal }),
    enabled: false,
  }).data;
  return useMemo(() => {
    const counts = new Map<number, number>(
      (summary.data?.sports ?? []).map((row) => [row.sport_id, row.free_slots]),
    );
    if (selectedId !== undefined && selectedGrid) {
      counts.set(selectedId, courtHoursFree(selectedGrid.venues));
    }
    return counts;
  }, [summary.data, selectedId, selectedGrid]);
}

/**
 * Sport picker: a row of photo tiles that scrolls sideways on phones and wraps on desktop. Each
 * tile is AU's facility photo, the sport in Playfair and how many court-hours are free that day.
 * The selected tile has an AU Red ring and its name in AU Red.
 */
export function SportTiles({ sports, selectedId, onSelect, date, loading }: SportTilesProps) {
  const counts = useFreeCounts(selectedId, date);
  const rowRef = useRef<HTMLDivElement>(null);
  const track = useScrollTrack(rowRef, [sports.length, loading]);
  // Keep the selected sport in view (a link or "Book another time" can open one further along).
  useEffect(() => {
    const row = rowRef.current;
    const tile = row?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!row || !tile) return;
    const left = tile.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + tile.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollTo?.({ left: Math.max(0, left - 20) });
    }
  }, [selectedId, loading, sports.length]);
  if (loading) {
    return (
      <div
        className="-mx-5 mt-5 flex gap-3 overflow-hidden px-5 md:mx-0 md:px-0"
        aria-hidden="true"
      >
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-[6.75rem] w-[5rem] shrink-0 rounded-md" />
        ))}
      </div>
    );
  }
  return (
    <div className="-mx-5 mt-5 md:mx-0">
      <div
        ref={rowRef}
        role="group"
        aria-label="Sport"
        className="flex gap-2.5 overflow-x-auto [scrollbar-width:none] px-5 pt-1 pb-1 md:px-1 lg:flex-wrap lg:overflow-visible"
      >
        {sports.map((sport) => {
          const on = sport.id === selectedId;
          const meta = sportMeta(sport.name);
          const free = counts.get(sport.id);
          return (
            <button
              key={sport.id}
              type="button"
              aria-pressed={on}
              onClick={() => {
                if (!on) onSelect(sport.id);
              }}
              className="group w-[5.25rem] shrink-0 rounded-md text-left lg:w-[6.5rem]"
            >
              <span
                className={cn(
                  'block aspect-[11/10] overflow-hidden rounded-md bg-offwhite transition-shadow',
                  // Rings are shadows, which Windows high contrast removes: an outline there.
                  on
                    ? 'ring-2 ring-au-red ring-offset-2 ring-offset-paper forced-colors:outline-3 forced-colors:outline-offset-2 forced-colors:outline-[Highlight] forced-colors:outline-solid'
                    : 'group-hover:ring-1 group-hover:ring-line-strong group-hover:ring-offset-2 group-hover:ring-offset-paper',
                )}
              >
                {meta.photo ? (
                  <SportPhoto sportName={sport.name} zoomed width={104} height={95} sizes="160px" />
                ) : (
                  <span className="flex size-full items-center justify-center">
                    <SportMark sportName={sport.name} size={36} mode="line" />
                  </span>
                )}
              </span>
              <span
                className={cn(
                  // Two lines rather than "Table tenn…" (raters, 22 Dec 2026: names clipped with
                  // larger letter and word spacing).
                  'mt-2 line-clamp-2 font-display text-[0.875rem] leading-[1.2] break-words lg:text-[0.9375rem]',
                  on ? 'text-au-red' : 'text-ink',
                )}
              >
                {sport.name}
              </span>
              <span className="mt-0.5 block text-[0.75rem] text-slate tabular-nums">
                {free === undefined ? (
                  <span aria-hidden="true">&nbsp;</span>
                ) : free > 0 ? (
                  `${free} free`
                ) : (
                  'None free'
                )}
              </span>
            </button>
          );
        })}
      </div>
      <ScrollTrackBar track={track} className="mt-2.5 lg:hidden" />
    </div>
  );
}
