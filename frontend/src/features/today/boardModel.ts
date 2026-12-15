/**
 * Pure helpers for the Today board (desktop) and game list (mobile). "Now" always comes from the
 * server (`server_time` in the board response), never from the device clock.
 */
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTime, formatTimeRange, formatTimeShort, minutesBetween } from '@/lib/time';
import { cleanReason, visibleLength } from '@/features/verifications/verificationModel';

/**
 * A staff cancel reason, as the API takes it (backend `CANCEL_REASON_MIN_LENGTH` / `_MAX_LENGTH`;
 * decisions R1 and H22): cleaned like a reject reason, then at least 5 characters the student can
 * see and at most 500 in all (counted like Python), because it goes into the email.
 */
export const CANCEL_REASON_MIN_LENGTH = 5;
export const CANCEL_REASON_MAX_LENGTH = 500;

/** The cleaned reason if the API will take it, else `null`. */
export function validCancelReason(text: string): string | null {
  const cleaned = cleanReason(text);
  const ok =
    visibleLength(cleaned) >= CANCEL_REASON_MIN_LENGTH &&
    [...cleaned].length <= CANCEL_REASON_MAX_LENGTH;
  return ok ? cleaned : null;
}

export interface SelectedSlot {
  venueId: number;
  start: string;
}

export interface BoardColumn {
  start: string;
  end: string;
}

export type CellKind = 'closed' | 'empty' | 'partial' | 'full';

const ts = (iso: string) => Date.parse(iso);

export function sameSlot(a: SelectedSlot | null, venueId: number, start: string): boolean {
  return a !== null && a.venueId === venueId && ts(a.start) === ts(start);
}

/** Distinct slot times across the shown courts, earliest first. */
export function boardColumns(courts: RosterCourt[]): BoardColumn[] {
  const byStart = new Map<number, BoardColumn>();
  for (const court of courts) {
    for (const slot of court.slots) {
      if (!byStart.has(ts(slot.start)))
        byStart.set(ts(slot.start), { start: slot.start, end: slot.end });
    }
  }
  return [...byStart.entries()].sort(([a], [b]) => a - b).map(([, column]) => column);
}

/** Index of the column being played now, or -1 (before opening / after closing). */
export function currentColumnIndex(columns: BoardColumn[], nowMs: number): number {
  return columns.findIndex((c) => ts(c.start) <= nowMs && nowMs < ts(c.end));
}

/** First column that hasn't ended yet (columns.length when the day is over). */
export function firstOpenColumnIndex(columns: BoardColumn[], nowMs: number): number {
  const index = columns.findIndex((c) => ts(c.end) > nowMs);
  return index === -1 ? columns.length : index;
}

export function cellKind(slot: RosterSlot): CellKind {
  if (slot.block_reason) return 'closed';
  if (slot.spots_left === 0) return 'full';
  if (slot.players.length === 0) return 'empty';
  return 'partial';
}

export function noShowCount(slot: RosterSlot): number {
  return slot.players.filter((p) => p.status === 'NO_SHOW').length;
}

export function isPast(slot: { end: string }, nowMs: number): boolean {
  return ts(slot.end) <= nowMs;
}

export function isRunning(slot: { start: string; end: string }, nowMs: number): boolean {
  return ts(slot.start) <= nowMs && nowMs < ts(slot.end);
}

export function courtLabel(court: Pick<RosterCourt, 'sport_name' | 'name'>): string {
  return `${court.sport_name} · ${court.name}`;
}

/** "4 players" / "2 players" / "Whole court". */
export function capacityLabel(capacity: number): string {
  return capacity <= 1 ? 'Whole court' : `${capacity} players`;
}

export function playersLabel(booked: number, capacity: number): string {
  return `${booked} of ${capacity} player${capacity === 1 ? '' : 's'}`;
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

/** "BTech · 2024 · graduating 2028"; the graduation part only when it is on file (13 Dec 2026). */
export function playerMeta(
  player: Pick<RosterPlayer, 'program' | 'admission_year' | 'graduation_year'>,
): string {
  const graduating = player.graduation_year ? ` · graduating ${player.graduation_year}` : '';
  return `${player.program?.name ?? 'Programme not given'} · ${player.admission_year ?? 'year not given'}${graduating}`;
}

/** "started 5 min ago" / "starts in 40 min" / "ended at 3:00 PM". */
export function slotTiming(slot: { start: string; end: string }, nowMs: number): string {
  if (nowMs < ts(slot.start)) {
    const mins = minutesBetween(nowMs, slot.start);
    if (mins < 60) return `starts in ${Math.max(1, mins)} min`;
    return `starts at ${formatTime(slot.start)}`;
  }
  if (nowMs < ts(slot.end)) {
    const mins = minutesBetween(slot.start, nowMs);
    return mins < 1 ? 'started just now' : `started ${mins} min ago`;
  }
  return `ended at ${formatTime(slot.end)}`;
}

export function slotTimeLine(slot: { start: string; end: string }, nowMs: number): string {
  return `${formatTimeRange(slot.start, slot.end)} · ${slotTiming(slot, nowMs)}`;
}

/** The words for a segment kept outside today's hours (#190); never colour alone. */
export const OUTSIDE_HOURS_LABEL = "Outside today's hours";

/** Accessible name for a board cell ("Badminton Court 1, 2 PM: 3 of 4 players booked, 1 no-show"). */
export function cellAccessibleName(court: RosterCourt, slot: RosterSlot, isNow: boolean): string {
  const outside = slot.outside_hours ? ", outside today's hours" : '';
  const where = `${court.sport_name} ${court.name}, ${formatTimeShort(slot.start)}${isNow ? ' (now)' : ''}${outside}`;
  if (slot.block_reason) return `${where}: closed, ${slot.block_reason}`;
  const noShows = noShowCount(slot);
  const booked =
    slot.players.length === 0
      ? 'Empty, no players booked'
      : `${slot.booked_count} of ${slot.capacity} player${slot.capacity === 1 ? '' : 's'} booked`;
  return `${where}: ${booked}${noShows > 0 ? `, ${noShows} no-show` : ''}`;
}

/** Can a no-show be marked yet? (server rule: from start + no_show_after_mins, same day). */
export function noShowAllowed(slot: RosterSlot, nowMs: number): boolean {
  return nowMs >= ts(slot.no_show_allowed_from);
}

/** "Practice" → "practice" (for "Closed · practice"). */
export function lowerFirstChar(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}
