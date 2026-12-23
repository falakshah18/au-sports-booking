import type { Booking, IsoDate } from '@/lib/api/types';
import { addDays, formatShortDate, IST_TIME_ZONE, toIstDateString } from '@/lib/time';
import { formatLongDay } from '@/features/booking/bookingUtils';

/** "Today, Saturday 19 December" / "Tomorrow, …" / "Yesterday, …" / "Sunday 20 December". */
export function dayHeading(date: IsoDate, today: IsoDate | undefined): string {
  const long = formatLongDay(date);
  if (today) {
    if (date === today) return `Today, ${long}`;
    if (date === addDays(today, 1)) return `Tomorrow, ${long}`;
    if (date === addDays(today, -1)) return `Yesterday, ${long}`;
  }
  return long;
}

/**
 * The booking made most recently first (`created_at`), so one made just now sits at the top.
 * When two were made at the same instant, or the timestamp is unusable, the sooner game comes
 * first and then the id, so the order never changes between replies.
 */
export function newestBookingFirst(a: Booking, b: Booking): number {
  const made = createdMs(b.created_at) - createdMs(a.created_at);
  if (made !== 0) return made;
  return Date.parse(a.start_time) - Date.parse(b.start_time) || a.id.localeCompare(b.id);
}

function createdMs(createdAt: string): number {
  const ms = Date.parse(createdAt);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Bookings grouped by their day, keeping the order they come in. */
export function groupByDay(bookings: readonly Booking[]): Array<[IsoDate, Booking[]]> {
  const groups = new Map<IsoDate, Booking[]>();
  for (const booking of bookings) {
    const list = groups.get(booking.booking_date);
    if (list) list.push(booking);
    else groups.set(booking.booking_date, [booking]);
  }
  return [...groups];
}

const dayMonthFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  day: 'numeric',
  month: 'short',
});

/**
 * The sign-off under an office cancellation's quoted reason (SPEC §4.8): "Sports office, 18 Dec"
 * with the IST date it was cancelled, "Sports office, 18 Dec 2025" when that is not this year,
 * and "Sports office" alone when the booking carries no `cancelled_at` (cancelled before the API
 * recorded it). `today` is the server's IST date when known, else the device's.
 */
export function officeSignOff(cancelledAt: string | null, today?: IsoDate): string {
  if (!cancelledAt || Number.isNaN(Date.parse(cancelledAt))) return 'Sports Office';
  const thisYear = (today ?? toIstDateString()).slice(0, 4);
  const sameYear = toIstDateString(cancelledAt).slice(0, 4) === thisYear;
  const day = sameYear
    ? dayMonthFormatter.format(new Date(cancelledAt))
    : formatShortDate(cancelledAt);
  return `Sports Office, ${day}`;
}
