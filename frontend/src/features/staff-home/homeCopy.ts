import { addDays, formatDayHeading, toIstDateString, toIstTimeString } from '@/lib/time';

/** "Good morning" / "Good afternoon" / "Good evening" by the server's IST hour. */
export function greetingFor(serverTime: string): string {
  const hour = Number(toIstTimeString(serverTime).slice(0, 2));
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

/** "5 hours", "40 minutes", "2 days" — how long someone has waited. */
export function waitedLong(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const hours = Math.floor(m / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.floor(hours / 24);
  return `${days} days`;
}

/** "in 10 min", "in 1 h 20 min", "now". */
export function startsIn(minutes: number): string {
  if (minutes <= 0) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

/** "Today" / "Tomorrow" / "Saturday" for a timestamp, relative to the server's date. */
export function dayLabel(iso: string, serverTime: string): string {
  const day = toIstDateString(iso);
  const today = toIstDateString(serverTime);
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  return formatDayHeading(day).split(' ')[0];
}

/** "Badminton Court 1", "Badminton Court 1 and Badminton Court 2", "Tennis Court 1 + 2 more". */
export function courtList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'Courts';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]} + ${names.length - 1} more`;
}

export function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}
