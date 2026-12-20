import type { Booking, IsoDate } from '@/lib/api/types';
import { addDays } from '@/lib/time';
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
