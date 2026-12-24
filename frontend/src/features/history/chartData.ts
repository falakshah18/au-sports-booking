/**
 * Pure helpers for the three History & export charts (G26/H26: bookings per month, use by court,
 * busiest hours). Display only; the numbers come from `GET /admin/analytics` (#73).
 */
import type { AnalyticsCourt, AnalyticsMonth, IsoDate } from '@/lib/api/types';

/** The charts' period: the first day of the month 11 months back, to today (12 months, ≤ 366 days). */
export function chartRange(today: IsoDate): { from: IsoDate; to: IsoDate } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)); // 1-12
  const index = year * 12 + (month - 1) - 11;
  const fromYear = Math.floor(index / 12);
  const fromMonth = (index % 12) + 1;
  return { from: `${fromYear}-${String(fromMonth).padStart(2, '0')}-01`, to: today };
}

// Fixed three-letter names ("Sep", not the "Sept" some locales give).
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const LONG_MONTH = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export interface MonthPoint {
  /** `YYYY-MM` */
  month: string;
  /** "Jan" (axis) */
  short: string;
  /** "January 2026" (table, screen readers) */
  long: string;
  bookings: number;
}

/** One point per month from `from` to `to`, zero where the server sent nothing for a month. */
export function monthSeries(
  monthly: readonly AnalyticsMonth[],
  from: IsoDate,
  to: IsoDate,
): MonthPoint[] {
  const byMonth = new Map(monthly.map((m) => [m.month, m.bookings]));
  const points: MonthPoint[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  // At most 13 months (a 366-day span): a broken range can never draw hundreds of bars.
  while (points.length < 13) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    if (key > last) break;
    const date = new Date(Date.UTC(year, month - 1, 1));
    points.push({
      month: key,
      short: SHORT_MONTHS[month - 1],
      long: LONG_MONTH.format(date),
      bookings: safeCount(byMonth.get(key)),
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return points;
}

/** Every hour from the first to the last busy one (IST), zero for quiet hours in between. */
export function hourSeries(
  byHour: ReadonlyArray<{ hour: number; bookings: number }>,
): Array<{ hour: number; bookings: number }> {
  const valid = byHour.filter((h) => Number.isInteger(h.hour) && h.hour >= 0 && h.hour <= 23);
  if (valid.length === 0) return [];
  const counts = new Map(valid.map((h) => [h.hour, safeCount(h.bookings)]));
  const first = Math.min(...counts.keys());
  const last = Math.max(...counts.keys());
  const points: Array<{ hour: number; bookings: number }> = [];
  for (let hour = first; hour <= last; hour += 1) {
    points.push({ hour, bookings: counts.get(hour) ?? 0 });
  }
  return points;
}

function hour12(hour: number): { h: number; meridiem: 'AM' | 'PM' } {
  const h = hour % 24;
  return { h: h % 12 || 12, meridiem: h < 12 ? 'AM' : 'PM' };
}

/** "5 PM" */
export function hourLabel(hour: number): string {
  const { h, meridiem } = hour12(hour);
  return `${h} ${meridiem}`;
}

/** "5–6 PM", "11 AM–12 PM", "11 PM–12 AM" */
export function hourRangeLabel(hour: number): string {
  const start = hour12(hour);
  const end = hour12(hour + 1);
  return start.meridiem === end.meridiem
    ? `${start.h}–${end.h} ${end.meridiem}`
    : `${start.h} ${start.meridiem}–${end.h} ${end.meridiem}`;
}

/**
 * The busiest hours: the three highest counts, plus every hour tied with the third (a tie used to
 * be drawn grey beside a highlighted hour with the same count; raters, 22 Dec 2026). Busiest
 * first, then by time.
 */
export function peakHours(hours: ReadonlyArray<{ hour: number; bookings: number }>): number[] {
  const busy = hours.filter((h) => h.bookings > 0);
  if (busy.length === 0) return [];
  const sorted = [...busy].sort((a, b) => b.bookings - a.bookings || a.hour - b.hour);
  const threshold = sorted[Math.min(2, sorted.length - 1)].bookings;
  return sorted.filter((h) => h.bookings >= threshold).map((h) => h.hour);
}

/** A bar's length in % of the largest value: never NaN, never below 0 or above 100. */
export function barPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, (value / max) * 100);
}

export interface CourtPoint {
  venueId: number;
  /** "Badminton · Court 1" (the sport once, even when the court's name already has it) */
  name: string;
  bookings: number;
  /** 0-100, rounded to whole numbers for display */
  usePct: number;
  /** "12%", or "under 1%" when some time was booked but it rounds to 0 (a year of few bookings) */
  useLabel: string;
  /** `utilization_pct` clamped to 0-100 (unrounded) */
  pct: number;
  /** Some of the court's open time was booked (`utilization_pct > 0`). */
  used: boolean;
}

/** Courts, most used first. */
export function courtSeries(courts: readonly AnalyticsCourt[]): CourtPoint[] {
  return courts
    .map((c) => {
      const sport = c.sport_name?.trim() ?? '';
      const venue = c.venue_name?.trim() ?? '';
      const name =
        sport && !venue.toLowerCase().includes(sport.toLowerCase()) ? `${sport} · ${venue}` : venue;
      const pct = Number.isFinite(c.utilization_pct)
        ? Math.min(100, Math.max(0, c.utilization_pct))
        : 0;
      const usePct = Math.round(pct);
      const bookings = safeCount(c.bookings);
      // A court with a booking was used, even when its share rounds to 0% (a few hours across a
      // year): the table beside the chart counts those bookings, so the chart must not deny them.
      const used = pct > 0 || bookings > 0;
      return {
        venueId: c.venue_id,
        name,
        bookings,
        usePct,
        useLabel: used && usePct === 0 ? 'under 1%' : `${usePct}%`,
        used,
        pct,
      };
    })
    .sort((a, b) => b.pct - a.pct || b.bookings - a.bookings || a.name.localeCompare(b.name));
}

function safeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** "1,520" (Indian digit grouping, as the office writes numbers) */
export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-IN').format(value);
}
