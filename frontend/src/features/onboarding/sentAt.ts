import { addDays, formatDate, formatTime, toIstDateString } from '@/lib/time';

/**
 * "Today, 10:42 AM" / "Yesterday, 4:10 PM" / "Tue 8 Dec, 9:00 AM" for when the photos were sent
 * (display only, so comparing with the device's IST date is fine).
 */
export function formatSentAt(iso: string, now: Date | number = Date.now()): string {
  const day = toIstDateString(iso);
  const today = toIstDateString(now);
  const time = formatTime(iso);
  if (day === today) return `Today, ${time}`;
  if (day === addDays(today, -1)) return `Yesterday, ${time}`;
  return `${formatDate(iso)}, ${time}`;
}
