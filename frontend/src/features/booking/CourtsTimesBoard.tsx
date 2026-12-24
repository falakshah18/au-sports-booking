import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/time';
import { formatSlotRange, hourParts, slotKey } from './bookingUtils';
import { SlotCell } from './SlotCell';
import { ScrollTrackBar } from './ScrollTrackBar';
import { useScrollTrack } from './useScrollMore';

export interface CourtsTimesBoardProps {
  courts: CourtSlots[];
  sportName: string;
  showEarlier: boolean;
  onToggleEarlier: () => void;
  selectedKey: string | null;
  highlightKey: string | null;
  onPick: (court: CourtSlots, slot: Slot) => void;
  /**
   * The server's clock. An hour that has ended folds behind "Earlier" even when the API calls it
   * "blocked" or "mine" (those outrank "past"), so a morning class never sits at the board's start.
   */
  now?: number;
}

/**
 * "Earlier" / "Hide" toggle for the hours that are over. Named in full ("Earlier times (6)", "Hide
 * earlier times"), starting with the visible word (WCAG 2.5.3), so it makes sense out of context.
 */
function EarlierToggle({
  pastCount,
  showEarlier,
  onToggle,
}: {
  pastCount: number;
  showEarlier: boolean;
  onToggle: () => void;
}) {
  if (pastCount === 0) return null;
  return (
    <button
      type="button"
      aria-expanded={showEarlier}
      aria-label={showEarlier ? 'Hide earlier times' : `Earlier times (${pastCount})`}
      onClick={onToggle}
      className="-ml-1 inline-flex min-h-11 items-center gap-0.5 rounded-md px-1 text-[0.8125rem] font-semibold whitespace-nowrap text-au-red hover:underline"
    >
      {showEarlier ? (
        <>
          Hide
          <ChevronRight aria-hidden="true" size={15} strokeWidth={2} />
        </>
      ) : (
        <>
          <ChevronLeft aria-hidden="true" size={15} strokeWidth={2} />
          Earlier
        </>
      )}
    </button>
  );
}

/** The focus ring reaches 5px past a cell's button (3px wide, 2px out): keep 6px clear. */
const RING_ROOM_PX = 6;

/** "7 PM" for a column head ("7:30 PM" keeps its minutes). */
function shortHour(start: string): string {
  const { clock, period } = hourParts(start);
  return `${clock.replace(/:00$/, '')} ${period}`;
}

/**
 * Courts × times board: courts as rows, hours as columns, one SlotButton per cell with the state
 * in words (Avl, Booked, Yours, Closed, Over). Phones scroll it sideways with the court names
 * pinned. Hours that are over fold behind "Earlier".
 */
export function CourtsTimesBoard({
  courts,
  sportName,
  showEarlier,
  onToggleEarlier,
  selectedKey,
  highlightKey,
  onPick,
  now,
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
      return !slot || isOver(slot, now);
    });

  const pastCount = starts.filter(isPastColumn).length;
  const columns = showEarlier ? starts : starts.filter((start) => !isPastColumn(start));

  // Sideways scroll cue: a slim track under the board shows the part in view and slides as the
  // student swipes, without covering any slot.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const track = useScrollTrack(scrollerRef, [columns.length, courts.length]);

  // One tab stop for the whole board; the arrow keys move inside it (roving tabindex). Raters,
  // 22 Dec 2026: every cell was a tab stop, about 100 Tabs to get past a busy day.
  const grid = courts.map((court) =>
    columns.map((start) =>
      byKey.has(slotKey(court.venue_id, start)) ? slotKey(court.venue_id, start) : null,
    ),
  );
  const keys = grid.flat().filter((key): key is string => key !== null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const hintId = useId();
  const tabKey =
    [focusKey, selectedKey, highlightKey].find((key) => key !== null && keys.includes(key)) ??
    keys.find((key) => byKey.get(key)?.state === 'open') ??
    keys[0] ??
    null;

  function moveFocus(event: KeyboardEvent<HTMLTableElement>) {
    const from = (event.target as HTMLElement).closest<HTMLElement>('[data-slot-key]')?.dataset
      .slotKey;
    if (!from) return;
    const row = grid.findIndex((cells) => cells.includes(from));
    if (row === -1) return;
    const col = grid[row].indexOf(from);
    const firstIn = (cells: (string | null)[]) => cells.find((key) => key !== null) ?? null;
    const lastIn = (cells: (string | null)[]) => firstIn([...cells].reverse());
    let to: string | null = null;
    switch (event.key) {
      case 'ArrowRight':
        to = firstIn(grid[row].slice(col + 1));
        break;
      case 'ArrowLeft':
        to = lastIn(grid[row].slice(0, col));
        break;
      case 'ArrowDown':
        to = firstIn(grid.slice(row + 1).map((cells) => cells[col]));
        break;
      case 'ArrowUp':
        to = lastIn(grid.slice(0, row).map((cells) => cells[col]));
        break;
      case 'Home':
        to = event.ctrlKey ? firstIn(grid.flat()) : firstIn(grid[row]);
        break;
      case 'End':
        to = event.ctrlKey ? lastIn(grid.flat()) : lastIn(grid[row]);
        break;
      default:
        return;
    }
    event.preventDefault(); // the arrows move between cells, not the page
    if (!to || to === from) return;
    setFocusKey(to);
    const cell = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-slot-key]')].find(
      (element) => element.dataset.slotKey === to,
    );
    cell?.querySelector('button')?.focus();
  }

  /**
   * The court names stay pinned over the hours scrolled under them, and the browser's own focus
   * scrolling ignores that: a cell focused there (the arrow keys, Tab back into a scrolled board)
   * is scrolled out from under them, with room for its focus ring (review of #354, WCAG 2.4.11).
   */
  function keepClearOfCourtNames(event: FocusEvent<HTMLTableElement>) {
    const scroller = scrollerRef.current;
    const target = event.target as HTMLElement;
    const names = target.closest('td')?.parentElement?.querySelector('th');
    if (!scroller || !names) return;
    const hidden =
      names.getBoundingClientRect().right - (target.getBoundingClientRect().left - RING_ROOM_PX);
    if (hidden > 0) scroller.scrollLeft = Math.max(0, scroller.scrollLeft - Math.ceil(hidden));
  }

  /** Earlier / later buttons (mouse users without a trackpad): most of a screen at a time. */
  function scrollTimes(direction: 1 | -1) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const reduce =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollBy({
      left: direction * Math.round(scroller.clientWidth * 0.8),
      behavior: reduce ? 'auto' : 'smooth',
    });
  }
  const atStart = track.progress <= 0.01;
  const atEnd = track.progress >= 0.99;

  return (
    <div className="-mx-5 md:mx-0">
      {/* From 768px the board reaches past the column, 10px left and 6px right, with the same room
          inside: the scroller clips what crosses its edges, and the focus rings ("Earlier", pulled
          4px left; the last hour) reach 5px past their buttons (review of #354). */}
      <div className="relative md:-mr-1.5 md:-ml-2.5">
        {/* More times to the right: the edge fades out (decorative; the buttons below say it). */}
        {track.overflow && !atEnd && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-linear-to-l from-paper to-transparent"
          />
        )}
        {/* relative: the screen-reader words inside the cells ("The time from your link", "No time")
            are clipped by this scroller, so they never stretch the page sideways (review of #354). */}
        <div
          ref={scrollerRef}
          data-scrolled={track.progress > 0 || undefined}
          className="group/board relative overflow-x-auto [scrollbar-width:none] pr-5 md:pr-1.5 lg:[scrollbar-width:thin]"
        >
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys
            are handled for the buttons inside (roving tabindex); the table itself takes no focus */}
          <table
            className="w-full border-collapse"
            aria-describedby={keys.length > 1 ? hintId : undefined}
            onKeyDown={moveFocus}
            onFocus={keepClearOfCourtNames}
          >
            <caption className="sr-only">
              {sportName}: courts and times. Each cell says whether the slot is available or booked.
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  // pt-1.5: "Earlier"'s ring reaches 5px above it, and the scroller clips there.
                  className="sticky left-0 z-10 w-[5.75rem] bg-paper pt-1.5 pr-1 pb-1 pl-5 text-left font-normal md:w-[5.125rem] md:pl-2.5 group-data-[scrolled]/board:shadow-[1px_0_0_var(--color-line),4px_0_6px_-4px_rgba(30,34,34,0.12)]"
                >
                  <span className="sr-only">Court</span>
                  <EarlierToggle
                    pastCount={pastCount}
                    showEarlier={showEarlier}
                    onToggle={onToggleEarlier}
                  />
                </th>
                {columns.map((start) => (
                  <th
                    key={start}
                    scope="col"
                    aria-label={formatTime(start)}
                    className="px-1 pt-1 pb-2 text-center text-[0.75rem] font-semibold whitespace-nowrap text-charcoal"
                  >
                    {shortHour(start)}
                  </th>
                ))}
                {columns.length === 0 && (
                  <th scope="col" className="px-3 py-2 text-left text-sm font-normal text-slate">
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
                    className="sticky left-0 z-10 bg-paper py-1.5 pr-2 pl-5 text-left align-middle text-[0.875rem] font-semibold whitespace-nowrap text-ink md:pl-2.5 group-data-[scrolled]/board:shadow-[1px_0_0_var(--color-line),4px_0_6px_-4px_rgba(30,34,34,0.12)]"
                  >
                    {court.name}
                  </th>
                  {columns.map((start, index) => {
                    const key = slotKey(court.venue_id, start);
                    const slot = byKey.get(key);
                    return (
                      <td
                        key={start}
                        className={cn(
                          'min-w-[3.75rem] py-1.5 align-middle',
                          // The first hour: room for its focus ring (5px) beside the pinned names,
                          // which are drawn over the cells (review of #354).
                          index === 0 ? 'pr-[3px] pl-1.5' : 'px-[3px]',
                        )}
                      >
                        {slot ? (
                          <SlotCell
                            court={court}
                            slot={slot}
                            selected={key === selectedKey}
                            highlighted={key === highlightKey}
                            onPick={onPick}
                            hideTime
                            tabIndex={key === tabKey ? 0 : -1}
                            onFocus={() => setFocusKey(key)}
                          />
                        ) : (
                          <span className="sr-only">No time</span>
                        )}
                      </td>
                    );
                  })}
                  {columns.length === 0 && (
                    <td className="px-3 py-3 text-sm text-slate">
                      Today’s booking hours have ended.
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p id={hintId} className="sr-only">
        Use the arrow keys to move between times and courts.
      </p>
      <div className="mt-2 flex items-center justify-center gap-3">
        {track.overflow && (
          <ScrollButton direction={-1} disabled={atStart} onClick={() => scrollTimes(-1)} />
        )}
        <ScrollTrackBar track={track} className="mx-0" />
        {track.overflow && (
          <ScrollButton direction={1} disabled={atEnd} onClick={() => scrollTimes(1)} />
        )}
      </div>
    </div>
  );
}

/**
 * "Scroll to later times" under the board, from 768px (phones swipe). aria-disabled at the ends,
 * so it keeps its place in the tab order and says why nothing happens.
 */
function ScrollButton({
  direction,
  disabled,
  onClick,
}: {
  direction: 1 | -1;
  disabled: boolean;
  onClick: () => void;
}) {
  const Icon = direction === 1 ? ChevronRight : ChevronLeft;
  return (
    <button
      type="button"
      aria-label={direction === 1 ? 'Scroll to later times' : 'Scroll to earlier times'}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className="hidden size-11 items-center justify-center rounded-full border border-line bg-white text-ink transition-colors hover:border-ink aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:border-line md:inline-flex forced-colors:border-[ButtonText]"
    >
      <Icon aria-hidden="true" size={18} strokeWidth={2} />
    </button>
  );
}

/** The hour is over: "past", or it ended by the server's clock (a closed or booked hour). */
function isOver(slot: Slot, now: number | undefined): boolean {
  return slot.state === 'past' || (now !== undefined && Date.parse(slot.end) <= now);
}

/**
 * A staff-typed reason inside a sentence: trimmed, no end punctuation ("Net repair." would end
 * in ".."), and the first letter lowered unless the word is an acronym ("PE class" stays).
 */
function reasonWords(reason: string): string {
  const words = reason
    .trim()
    .replace(/[.!?。]+$/u, '')
    .trim();
  if (!words) return '';
  const [first, second = ''] = [...words];
  const acronym = second !== second.toLowerCase();
  return acronym ? words : first.toLowerCase() + words.slice(first.length);
}

/**
 * The note under the board: why courts are closed ("Court 4 is closed 7:00 – 9:00 PM for team
 * practice."), from runs of closed hours still to come, then how to book. At most two closures are
 * named; the cells say the rest.
 */
function closureSentences(courts: CourtSlots[], now: number | undefined): string[] {
  // Runs of closed hours per court, then courts with the same run and reason share one sentence.
  const groups = new Map<string, { courts: string[]; range: string; reason: string }>();
  for (const court of courts) {
    let run: { start: string; end: string; reason: string } | null = null;
    const flush = () => {
      if (!run) return;
      const range = formatSlotRange(run.start, run.end);
      const key = `${range}|${run.reason}`;
      const group = groups.get(key) ?? { courts: [], range, reason: run.reason };
      group.courts.push(court.name);
      groups.set(key, group);
      run = null;
    };
    for (const slot of court.slots) {
      // A closure that is already over is not news.
      if (slot.state === 'blocked' && !isOver(slot, now)) {
        const reason = reasonWords(slot.block_reason ?? '');
        if (run && run.end === slot.start && run.reason === reason) {
          run.end = slot.end;
        } else {
          flush();
          run = { start: slot.start, end: slot.end, reason };
        }
      } else {
        flush();
      }
    }
    flush();
  }
  return [...groups.values()].map(({ courts: names, range, reason }) => {
    const who =
      names.length === 1
        ? `${names[0]} is`
        : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are`;
    const why = reason ? ` for ${reason}` : '';
    return `${who} closed ${range}${why}.`;
  });
}

export function BoardNote({
  courts,
  readOnly,
  now,
}: {
  courts: CourtSlots[];
  readOnly: boolean;
  /** The server's clock: closures that have ended are left out. */
  now?: number;
}) {
  const closures = closureSentences(courts, now);
  const shown = closures.slice(0, 2);
  const first = courts.find((court) => court.slots.length > 0)?.slots[0];
  const minutes = first
    ? Math.round((Date.parse(first.end) - Date.parse(first.start)) / 60_000)
    : 0;
  const length =
    minutes === 60
      ? 'one hour'
      : minutes % 60 === 0
        ? `${minutes / 60} hours`
        : `${minutes} minutes`;
  // As on main (#345): with nothing free, say why instead of "Choose a free time".
  const free = courts.some((court) =>
    court.slots.some((slot) => slot.state === 'open' || slot.state === 'last'),
  );
  const limited =
    !free && courts.some((court) => court.slots.some((slot) => slot.state === 'limit'));
  return (
    <p className="mt-3 flex gap-2 text-[0.8125rem] leading-[1.45] text-slate">
      <Info aria-hidden="true" size={16} strokeWidth={1.75} className="mt-px shrink-0" />
      <span>
        {shown.map((sentence) => (
          <span key={sentence}>{sentence} </span>
        ))}
        {closures.length > shown.length && <span>Other closed times say why in the cell. </span>}
        {minutes > 0 && <span>Each slot is {length}. </span>}
        {/* "Click" was chosen by screen width and showed on touch iPads (raters, 22 Dec 2026). */}
        {!readOnly &&
          (free ? (
            <span>Choose an available time to book it.</span>
          ) : (
            <span>
              {limited
                ? "You've used your bookings for this day."
                : 'No available times are left on this day.'}
            </span>
          ))}
      </span>
    </p>
  );
}
