import { toIstDateString } from '@/lib/time';
import type { IsoDateTime, SlotGrid, Slot } from '@/lib/api/types';

export interface InviteTarget {
  sportId: number;
  venueId: number;
  start: IsoDateTime;
}

export type InviteParams = (InviteTarget & { date: string }) | { error: 'invalid' };

/** `/book?sport=&venue=&start=` on `origin`; `URLSearchParams` encodes `+05:30` as `%2B05%3A30`. */
export function buildInviteUrl(
  { sportId, venueId, start }: InviteTarget,
  origin: string = window.location.origin,
): string {
  const q = new URLSearchParams({ sport: String(sportId), venue: String(venueId), start });
  return `${origin}/book?${q.toString()}`;
}

const POSITIVE_INT = /^[1-9]\d{0,9}$/;
// Date, time with optional fraction, then Z or ±HH:MM (an offset is required).
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function validInstant(s: string): boolean {
  const m = ISO_INSTANT.exec(s);
  if (!m) return false;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || se > 59) return false;
  // Day must exist in that month (Date would roll 31 Feb over).
  if (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  const off = /([+-])(\d{2}):(\d{2})$/.exec(s);
  if (off && (Number(off[2]) > 23 || Number(off[3]) > 59)) return false;
  return !Number.isNaN(Date.parse(s));
}

export function parseInviteParams(search: string): InviteParams {
  const p = new URLSearchParams(search);
  const sport = p.get('sport');
  const venue = p.get('venue');
  let start = p.get('start');
  if (!sport || !venue || !start || !POSITIVE_INT.test(sport) || !POSITIVE_INT.test(venue)) {
    return { error: 'invalid' };
  }
  // A chat app can turn the `+` of `+05:30` into a space.
  start = start.trim().replace(/ (\d{2}:\d{2})$/, '+$1');
  if (!validInstant(start)) return { error: 'invalid' };
  return { sportId: Number(sport), venueId: Number(venue), start, date: toIstDateString(start) };
}

export type InviteMiss = 'not_found' | 'past' | 'full' | 'mine' | 'blocked' | 'limit';

/** Copy for each reason a friend cannot book the linked slot. */
export const INVITE_MISS_COPY: Record<InviteMiss, string> = {
  not_found: 'That game is no longer available. Pick another time below.',
  past: 'That game has already finished.',
  full: 'This game is full now.',
  mine: "You've already booked this game.",
  blocked: 'This court is unavailable at that time.',
  limit: "You've reached your booking limit for that day.",
};

/** Find the linked slot by instant (not string), or say why it can't be booked. */
export function matchInviteSlot(
  grid: SlotGrid,
  venueId: number,
  start: IsoDateTime,
): { slot: Slot } | { reason: InviteMiss } {
  const t = Date.parse(start);
  const slot = grid.venues
    .find((v) => v.venue_id === venueId)
    ?.slots.find((s) => Date.parse(s.start) === t);
  if (!slot) return { reason: 'not_found' };
  if (slot.state === 'open' || slot.state === 'last') return { slot };
  return { reason: slot.state };
}
