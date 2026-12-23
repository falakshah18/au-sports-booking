/**
 * AU Native wording for the confirm sheet and "You're in!" (handoff SPEC §4.6, §4.7, §6): the
 * written-out days ("Today, Sat 19 Dec" / "Today, Saturday 19 Dec") and the quota sentences.
 * Pure helpers, no React. Numbers come from the server's quota, never hard-coded.
 */
import type { IsoDate } from '@/lib/api/types';
import { addDays, IST_TIME_ZONE } from '@/lib/time';
import type { QuotaSummary } from './bookingUtils';

const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

const longDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

/** "Sat 19 Dec" (no comma, whatever the ICU version puts between the parts). */
function dayParts(formatter: Intl.DateTimeFormat, date: IsoDate): string {
  const parts = formatter.formatToParts(new Date(`${date}T12:00:00+05:30`));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}`;
}

function relative(date: IsoDate, today: IsoDate | undefined): string | null {
  if (!today) return null;
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  if (date === addDays(today, -1)) return 'Yesterday';
  return null;
}

/** Confirm sheet: "Today, Sat 19 Dec" / "Tomorrow, Sun 20 Dec" / "Mon 21 Dec". */
export function sheetDay(date: IsoDate, today: IsoDate | undefined): string {
  const day = dayParts(shortDay, date);
  const rel = relative(date, today);
  return rel ? `${rel}, ${day}` : day;
}

/** "You're in!": "Today, Saturday 19 Dec" / "Monday 21 Dec". */
export function successDay(date: IsoDate, today: IsoDate | undefined): string {
  const day = dayParts(longDay, date);
  const rel = relative(date, today);
  return rel ? `${rel}, ${day}` : day;
}

const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];

/** "second", "third" … "tenth", then "11th", "12th", "21st", "22nd". */
export function ordinal(n: number): string {
  if (n >= 1 && n <= ORDINALS.length) return ORDINALS[n - 1];
  const tens = n % 100;
  const suffix =
    tens >= 11 && tens <= 13 ? 'th' : (({ 1: 'st', 2: 'nd', 3: 'rd' } as const)[n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/** Valid, whole, positive count from the server, or null. */
const count = (n: number | null | undefined): number | null =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;

/**
 * Confirm sheet quota sentence (SPEC §4.6), `when` is "today" or "on Sat, 12 Dec":
 * - last one of several: "This is your second booking today, so it uses the last one."
 * - otherwise: "This uses 1 of your 2 bookings today."; a limit of 1: "This uses your 1 booking today."
 * Per-court quotas keep "on this court": `remaining` there is the court with most left, so the
 * "last one" sentence could be wrong for the court picked.
 */
export function confirmQuotaSentence(quota: QuotaSummary | null, when: string): string | null {
  if (!quota) return null;
  const limit = count(quota.limit);
  if (!limit) return null;
  const where = quota.scope === 'per_court' ? ' on this court' : '';
  if (limit === 1) return `This uses your 1 booking${where} ${when}.`;
  if (quota.scope === 'per_sport' && quota.remaining === 1) {
    return `This is your ${ordinal(limit)} booking ${when}, so it uses the last one.`;
  }
  return `This uses 1 of your ${limit} bookings${where} ${when}.`;
}

/**
 * "You're in!" line (SPEC §4.7). `remaining` is what is left after this booking; `limit` the
 * daily limit. Unknown remaining: just "The whole court is yours."
 */
export function successLine(
  remaining: number | null | undefined,
  limit: number | null | undefined,
  when: string,
  /** The limit is per sport: "You can book 1 more Badminton court today." */
  sportName?: string,
): string {
  const base = 'The whole court is yours.';
  const left = count(remaining);
  if (left === null) return base;
  if (left > 0) {
    const what = sportName ? ` ${sportName} ${left === 1 ? 'court' : 'courts'}` : '';
    return `${base} You can book ${left} more${what} ${when}.`;
  }
  const max = count(limit);
  if (max === 1) return `${base} That was your only booking ${when}.`;
  if (max) return `${base} That was your ${ordinal(max)} booking ${when}.`;
  return `${base} That was your last booking ${when}.`;
}
