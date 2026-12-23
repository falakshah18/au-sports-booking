import type { AdminSport, SportChangePreview } from '@/lib/api/types';
import { charLength, cleanName, nameProblem } from '@/lib/text';

/** Most open courts one sport can have (backend `MAX_COURTS`). */
export const MAX_COURTS = 20;
/** Longest sport name, in characters (backend `SPORT_NAME_MAX_LENGTH`). */
export const SPORT_NAME_MAX = 50;
/** Bookings the preview lists; its counts cover all of them (backend `PREVIEW_BOOKINGS_LIMIT`). */
export const PREVIEW_LISTED = 20;

const NO_LETTER_MESSAGE = 'Use at least one letter in the sport name.';
const LETTER = /\p{L}/u;

const SAME_SCRIPT_MESSAGE =
  'Use letters from one writing system in the name (not Latin mixed with Cyrillic or Greek).';

/** A sport name as the API stores it: composed, trimmed, every run of spaces made one. */
export function cleanSportName(text: string): string {
  return cleanName(text).split(/\s+/u).filter(Boolean).join(' ');
}

/** Letters of these scripts look like Latin ones, so a name mixing them could pass for another. */
const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * What is wrong with a sport name, in the API's words, or null when it would be accepted: plain
 * text only, 1 to 50 characters after cleaning, and not Latin mixed with Cyrillic or Greek.
 */
export function sportNameProblem(text: string): string | null {
  const base = nameProblem(text, SPORT_NAME_MAX, 'sport');
  if (base) return base;
  const name = cleanSportName(text);
  if (charLength(name) > SPORT_NAME_MAX)
    return `Keep the sport name to ${SPORT_NAME_MAX} characters or fewer.`;
  // "🎾🎾" can't be read out or searched for (raters, 22 Dec 2026): one letter, any script.
  if (!LETTER.test(name)) return NO_LETTER_MESSAGE;
  return LATIN.test(name) && LOOKALIKE.test(name) ? SAME_SCRIPT_MESSAGE : null;
}

/** `1 court`, `4 courts`. */
export const courtsWord = (n: number) => `${n} ${n === 1 ? 'court' : 'courts'}`;
export const bookingsWord = (n: number) => `${n} ${n === 1 ? 'booking' : 'bookings'}`;
export const studentsWord = (n: number) => `${n} ${n === 1 ? 'student' : 'students'}`;

/** A whole number of courts from 1 to `MAX_COURTS` (what the API accepts). */
export const isValidCourtCount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_COURTS;

/**
 * What saving a number of courts does to a sport: nothing, add courts, or retire the highest ones.
 * Retiring (and closing) cancels bookings, so those two ask first (the confirm sheet).
 */
export type CountChange = 'none' | 'add' | 'retire';

export function countChange(sport: Pick<AdminSport, 'court_count'>, wanted: number): CountChange {
  if (wanted === sport.court_count) return 'none';
  return wanted > sport.court_count ? 'add' : 'retire';
}

/** The names a preview lists, lowest number first ("Court 3", then "Court 4"). */
export function sortedCourtNames(courts: Array<{ name: string }>): string[] {
  const number = (name: string) => Number(/(\d{1,6})\s*$/u.exec(name)?.[1] ?? 0);
  return courts.map((c) => c.name).sort((a, b) => number(a) - number(b) || a.localeCompare(b));
}

/** "Court 4", "Court 3 and Court 4", "Court 1, Court 2 and Court 3", "Court 1, Court 2 and 5 other courts". */
export function courtNamesPhrase(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'a court';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} other courts`;
}

/**
 * What a preview says will be cancelled, as one comparable string: the counts, the courts with
 * their bookings and the ids of the listed bookings. The confirm sheet compares two of these, so
 * "one booking came and one went" (same counts) still counts as changed.
 */
export function previewSignature(preview: SportChangePreview): string {
  return JSON.stringify([
    preview.affected_bookings_count,
    preview.affected_students_count,
    [...preview.courts].map((c) => [c.name, c.bookings_count]).sort(),
    preview.bookings.map((b) => b.booking_id).sort(),
  ]);
}

/** One plain sentence for the confirm sheet: what saving does, from the preview counts. */
export function previewSentence(
  preview: SportChangePreview,
  what: { kind: 'courts'; names: string[] } | { kind: 'sport'; name: string },
): string {
  const where = what.kind === 'sport' ? what.name : courtNamesPhrase(what.names);
  const verb = what.kind === 'sport' ? 'Closing' : 'Retiring';
  if (preview.affected_bookings_count === 0) {
    return `Nobody has a booking to come on ${where}, so no bookings are cancelled.`;
  }
  const emailed =
    preview.affected_students_count === 1
      ? 'emails that student'
      : `emails those ${studentsWord(preview.affected_students_count)}`;
  return `${verb} ${where} cancels ${bookingsWord(preview.affected_bookings_count)} and ${emailed}.`;
}
