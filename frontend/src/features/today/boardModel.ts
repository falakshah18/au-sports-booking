/**
 * Pure helpers for the Today board (desktop) and game list (mobile). "Now" always comes from the
 * server (`server_time` in the board response), never from the device clock.
 */
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { withoutDirectionControls } from '@/lib/names';
import { STAFF_BOOKING_LABEL } from '@/lib/staffBooking';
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

/** One booking is one whole court: a slot is closed, free, or booked by one student. */
export type CellKind = 'closed' | 'free' | 'booked';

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
  return slot.players.length > 0 ? 'booked' : 'free';
}

/** The student who booked the court for this time, if anyone. */
export function booker(slot: RosterSlot): RosterPlayer | null {
  return slot.players[0] ?? null;
}

export function isPast(slot: { end: string }, nowMs: number): boolean {
  return ts(slot.end) <= nowMs;
}

export function isRunning(slot: { start: string; end: string }, nowMs: number): boolean {
  return ts(slot.start) <= nowMs && nowMs < ts(slot.end);
}

export function courtLabel(court: Pick<RosterCourt, 'sport_name' | 'venue_name'>): string {
  return `${court.sport_name} · ${court.venue_name}`;
}

/** The player's name, or their initials when the account has none. */
export function playerName(player: Pick<RosterPlayer, 'full_name' | 'initials'>): string {
  const name = player.full_name === null ? null : withoutDirectionControls(player.full_name);
  return name?.trim() ? name : player.initials;
}

export { firstName } from '@/lib/names';

/** "Aisha V." — short enough for a board cell. */
export function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length < 2) return parts[0] || fullName;
  return `${parts[0]} ${parts[parts.length - 1].charAt(0)}.`;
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

/** Accessible name for a board cell ("Badminton Court 1, 2 PM: Aisha V., booked by Aisha Verma"). */
export function cellAccessibleName(
  court: RosterCourt,
  slot: RosterSlot,
  isNow: boolean,
  past = false,
): string {
  const outside = slot.outside_hours ? ", outside today's hours" : '';
  const where = `${court.sport_name} ${court.venue_name}, ${formatTimeShort(slot.start)}${isNow ? ' (now)' : ''}`;
  // The name starts with the words the cell shows ("Closed", "Free" / "Not booked" once the time
  // has passed, the booker's short name, with "Outside hours" after it), so speech users can say
  // what they see (WCAG 2.5.3 label in name).
  if (slot.block_reason) return `${where}${outside}: Closed, ${slot.block_reason}`;
  const who = booker(slot);
  if (!who) return `${where}${outside}: ${past ? 'Not booked' : 'Free'}`;
  const name = playerName(who);
  const staff = who.booked_by_staff ? ` ${STAFF_BOOKING_LABEL}` : '';
  const shown = `${shortName(name)}${staff}${slot.outside_hours ? ' Outside hours' : ''}`;
  return `${where}: ${shown}, booked by ${name}${who.booked_by_staff ? ' (staff)' : ''}`;
}

/** "Practice" → "practice" (for "Closed · practice"). */
export function lowerFirstChar(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}
