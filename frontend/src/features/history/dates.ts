/**
 * Plain-language date labels shared by the History, Activity log, Staff and Block pages.
 * Display only — never use these for slot logic (that comes from the server's clock).
 */
import { addDays, formatDate, formatTime, toIstDateString } from '@/lib/time';

type Now = Date | number;

function isoDate(value: string): string {
  return value.length === 10 ? value : toIstDateString(value);
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "Today" / "Yesterday" / "Tomorrow" / "Sat 13 Dec" for an ISO timestamp or `YYYY-MM-DD`. */
export function dayLabel(value: string, now: Now = Date.now()): string {
  const date = isoDate(value);
  const today = toIstDateString(now);
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  if (date === addDays(today, 1)) return 'Tomorrow';
  return formatDate(date);
}

/** "Today, 2:00 PM" / "Sat 13 Dec, 6:00 PM". */
export function whenLabel(iso: string, now: Now = Date.now()): string {
  return `${dayLabel(iso, now)}, ${formatTime(iso)}`;
}

/** "Now" · "Today, 3:40 PM" · "Yesterday" · "3 days ago" · "12 Nov" · "Not signed in yet". */
export function lastActiveLabel(iso: string | null, now: Now = Date.now()): string {
  if (!iso) return 'Not signed in yet';
  const nowMs = typeof now === 'number' ? now : now.getTime();
  if (Math.abs(nowMs - Date.parse(iso)) < 15 * 60_000) return 'Now';
  const days = daysBetween(isoDate(iso), toIstDateString(now));
  if (days === 0) return `Today, ${formatTime(iso)}`;
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return `${days} days ago`;
  return formatDate(iso);
}

/** First day of the month of `date` (`YYYY-MM-01`). */
export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** Monday of the week containing `date`. */
export function weekStart(date: string): string {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, -weekday);
}

/** The server's "today" from a `server_time` (e.g. the polled Home summary), else the device's IST date. */
export function serverToday(serverTime: string | undefined): string {
  return toIstDateString(serverTime ?? Date.now());
}
