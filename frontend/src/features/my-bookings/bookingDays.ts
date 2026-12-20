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
  if (!cancelledAt || Number.isNaN(Date.parse(cancelledAt))) return 'Sports office';
  const thisYear = (today ?? toIstDateString()).slice(0, 4);
  const sameYear = toIstDateString(cancelledAt).slice(0, 4) === thisYear;
  const day = sameYear
    ? dayMonthFormatter.format(new Date(cancelledAt))
    : formatShortDate(cancelledAt);
  return `Sports office, ${day}`;
}
