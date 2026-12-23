import { Ban, Radio } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import type { RosterCourt, RosterSlot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { STAFF_BOOKING_LABEL } from '@/lib/staffBooking';
import { formatTimeShort } from '@/lib/time';
import {
  booker,
  cellAccessibleName,
  cellKind,
  isPast,
  playerName,
  sameSlot,
  shortName,
  type BoardColumn,
  type SelectedSlot,
} from './boardModel';

export interface CourtsHoursBoardProps {
  courts: RosterCourt[];
  /** The hour columns to show (earlier hours may be folded away). */
  columns: BoardColumn[];
  /** Start of the column being played now (labelled "Now"), if any. */
  nowStart: string | null;
  nowMs: number;
  selected: SelectedSlot | null;
  onSelect: (slot: SelectedSlot, trigger?: HTMLButtonElement) => void;
}

const ts = (iso: string) => Date.parse(iso);

/**
 * Desktop Today board (AD02, AD11): courts as rows (grouped by sport), hours as columns, the
 * current hour labelled "Now". One booking is one whole court, so each cell names who booked it
 * (or says Free / Closed) and opens the booking details. Keyboard: Tab enters the grid once, arrow keys / Home / End move between
 * cells, Enter or Space opens the roster.
 */
export function CourtsHoursBoard({
  courts,
  columns,
  nowStart,
  nowMs,
  selected,
  onSelect,
}: CourtsHoursBoardProps) {
  const [active, setActive] = useState<{ r: number; c: number } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const sports = [...new Map(courts.map((c) => [c.sport_id, c.sport_name])).entries()];
  const showSportRows = sports.length > 1;
  // Rows in display order (grouped by sport); the row index drives arrow-key navigation.
  const rows = sports.flatMap(([sportId]) => courts.filter((court) => court.sport_id === sportId));
  const groups = sports.map(([sportId, sportName]) => ({
    sportId,
    sportName,
    rows: rows.flatMap((court, r) => (court.sport_id === sportId ? [{ court, r }] : [])),
  }));
  const nowCol = nowStart ? columns.findIndex((c) => ts(c.start) === ts(nowStart)) : -1;

  // Roving tab stop: the last focused cell, else the selected one, else "Now" on the first court.
  const selectedRow = selected ? rows.findIndex((c) => c.venue_id === selected.venueId) : -1;
  const selectedCol = selected ? columns.findIndex((c) => ts(c.start) === ts(selected.start)) : -1;
  const activeInRange = active && active.r < rows.length && active.c < columns.length;
  const tabStop =
    (activeInRange ? active : null) ??
    (selectedRow >= 0 && selectedCol >= 0
      ? { r: selectedRow, c: selectedCol }
      : { r: 0, c: Math.max(0, nowCol) });

  function moveFrom(event: KeyboardEvent<HTMLButtonElement>, r: number, c: number) {
    let next: { r: number; c: number } | null = null;
    if (event.key === 'ArrowRight') next = { r, c: Math.min(columns.length - 1, c + 1) };
    else if (event.key === 'ArrowLeft') next = { r, c: Math.max(0, c - 1) };
    else if (event.key === 'ArrowDown') next = { r: Math.min(rows.length - 1, r + 1), c };
    else if (event.key === 'ArrowUp') next = { r: Math.max(0, r - 1), c };
    else if (event.key === 'Home') next = { r, c: 0 };
    else if (event.key === 'End') next = { r, c: columns.length - 1 };
    if (!next) return;
    event.preventDefault();
    const cell = tableRef.current?.querySelector<HTMLElement>(
      `[data-r="${next.r}"][data-c="${next.c}"]`,
    );
    if (cell) {
      setActive(next);
      cell.focus();
    }
  }

  return (
    <div className="overflow-x-auto rounded-au border border-line bg-white">
      <table ref={tableRef} className="w-full border-collapse">
        <caption className="sr-only">
          Courts and hours today. Each cell shows who booked the court. Use the arrow keys to move
          between cells and Enter to see the booking.
        </caption>
        <thead>
          <tr className="border-b border-line bg-offwhite/60">
            <th scope="col" className="w-40 min-w-36 px-4 py-2.5 text-left">
              <span className="sr-only">Court</span>
            </th>
            {columns.map((column, c) => (
              <th
                key={column.start}
                scope="col"
                className="px-1 py-2 text-center text-sm font-semibold text-charcoal"
              >
                {c === nowCol ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-au-red px-3 py-1 text-white">
                    <Radio aria-hidden="true" size={15} strokeWidth={2} />
                    Now
                    <span className="sr-only">, {formatTimeShort(column.start)}</span>
                  </span>
                ) : (
                  <time dateTime={column.start}>{formatTimeShort(column.start)}</time>
                )}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map(({ sportId, sportName, rows: groupRows }) => (
          <tbody key={sportId}>
            {showSportRows && (
              <tr>
                <th
                  scope="colgroup"
                  colSpan={columns.length + 1}
                  className="bg-canvas px-4 pt-3 pb-1 text-left text-[0.8125rem] font-semibold text-slate"
                >
                  {sportName}
                </th>
              </tr>
            )}
            {groupRows.map(({ court, r }) => {
              return (
                <tr key={court.venue_id} className="border-b border-line last:border-b-0">
                  <th scope="row" className="px-4 py-2 text-left align-middle">
                    <span className="block font-semibold text-ink">{court.venue_name}</span>
                  </th>
                  {columns.map((column, c) => {
                    const slot = court.slots.find((s) => ts(s.start) === ts(column.start));
                    return (
                      <td key={column.start} className="p-1">
                        {slot ? (
                          <BoardCell
                            court={court}
                            slot={slot}
                            r={r}
                            c={c}
                            isNow={c === nowCol}
                            past={isPast(slot, nowMs)}
                            selected={sameSlot(selected, court.venue_id, slot.start)}
                            tabIndex={tabStop.r === r && tabStop.c === c ? 0 : -1}
                            onFocus={() => setActive({ r, c })}
                            onKeyDown={(event) => moveFrom(event, r, c)}
                            onSelect={(trigger) =>
                              onSelect({ venueId: court.venue_id, start: slot.start }, trigger)
                            }
                          />
                        ) : (
                          <span className="sr-only">No slot</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

interface BoardCellProps {
  court: RosterCourt;
  slot: RosterSlot;
  r: number;
  c: number;
  isNow: boolean;
  past: boolean;
  selected: boolean;
  tabIndex: number;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onSelect: (trigger?: HTMLButtonElement) => void;
}

function BoardCell({
  court,
  slot,
  r,
  c,
  isNow,
  past,
  selected,
  tabIndex,
  onFocus,
  onKeyDown,
  onSelect,
}: BoardCellProps) {
  const kind = cellKind(slot);
  const who = booker(slot);
  const styles = {
    closed: 'border-dashed border-blocked-line bg-blocked text-slate',
    booked: past ? 'border-line bg-paper text-slate' : 'border-transparent bg-booked text-ink',
    free: past
      ? 'border-line bg-paper text-slate'
      : 'border-charcoal/60 bg-white font-semibold text-ink',
  }[kind];

  return (
    <button
      type="button"
      data-r={r}
      data-c={c}
      tabIndex={tabIndex}
      aria-pressed={selected}
      aria-label={cellAccessibleName(court, slot, isNow, past)}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn(
        'flex h-14 w-full min-w-[5.5rem] flex-col items-center justify-center gap-1.5 rounded-au border px-2.5 transition-colors',
        'hover:border-au-red',
        styles,
        selected && 'border-2 border-au-red bg-white text-ink',
      )}
    >
      {kind === 'closed' ? (
        <>
          <Ban aria-hidden="true" size={16} strokeWidth={2} />
          <span className="text-xs font-semibold">Closed</span>
        </>
      ) : who ? (
        <>
          <span className="w-full truncate text-center text-[0.9375rem] font-semibold">
            {shortName(playerName(who))}
          </span>
          {who.booked_by_staff && (
            // A word, not colour alone (open item 35); the space keeps it apart from the name.
            <>
              {' '}
              <span className="text-xs font-semibold">{STAFF_BOOKING_LABEL}</span>
            </>
          )}
          {slot.outside_hours && (
            // The space keeps the name and "Outside hours" apart in the text (WCAG 2.5.3).
            <>
              {' '}
              <span className="text-xs font-semibold">Outside hours</span>
            </>
          )}
        </>
      ) : (
        <span className="text-[0.9375rem] font-semibold">{past ? 'Not booked' : 'Free'}</span>
      )}
    </button>
  );
}

/** Colour key below the board (AD02). */
export function BoardKey() {
  const items = [
    { swatch: 'border-charcoal/60 bg-white', label: 'Free — students can book' },
    { swatch: 'border-transparent bg-booked', label: 'Booked — shows who booked the court' },
    { swatch: 'border-dashed border-blocked-line bg-blocked', label: 'Closed by the office' },
  ];
  return (
    <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate" aria-label="Key">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-2">
          <span aria-hidden="true" className={cn('size-4 shrink-0 rounded border', item.swatch)} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
