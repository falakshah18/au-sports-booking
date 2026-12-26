/**
 * Block courts: the form draft, its validation, the API body, grouping of block rows into the
 * "Coming up" cards, and the plain-language labels used on AD04 / AM07–AM09.
 */
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type {
  Block,
  BlockConflict,
  BlockInput,
  BlockPreview,
  BlockScope,
  BlockUpdateInput,
  Weekday,
} from '@/lib/api/types';
import { charLength, cleanReason, visibleLength } from '@/lib/text';
import {
  addDays,
  formatDate,
  formatTime,
  hhmmToMinutes,
  istDateTime,
  istWeekday,
  minutesToHhmm,
  toIstDateString,
  toIstTimeString,
} from '@/lib/time';

/* ───────────────────────────── Weekdays ───────────────────────────── */

export const WEEKDAYS: ReadonlyArray<{
  value: Weekday;
  short: string;
  letter: string;
  long: string;
}> = [
  { value: 0, short: 'Mon', letter: 'M', long: 'Monday' },
  { value: 1, short: 'Tue', letter: 'T', long: 'Tuesday' },
  { value: 2, short: 'Wed', letter: 'W', long: 'Wednesday' },
  { value: 3, short: 'Thu', letter: 'T', long: 'Thursday' },
  { value: 4, short: 'Fri', letter: 'F', long: 'Friday' },
  { value: 5, short: 'Sat', letter: 'S', long: 'Saturday' },
  { value: 6, short: 'Sun', letter: 'S', long: 'Sunday' },
];

export function weekdayOf(date: string): Weekday {
  return istWeekday(istDateTime(date, '12:00')) as Weekday;
}

/** "Mon, Wed and Fri" · "every day" · "weekdays". */
export function weekdaysPhrase(days: readonly Weekday[]): string {
  const sorted = [...new Set(days)].sort();
  if (sorted.length === 7) return 'every day';
  if (sorted.length === 5 && sorted.every((d, i) => d === i)) return 'weekdays';
  const names = sorted.map((d) => WEEKDAYS[d].short);
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/* ───────────────────────────── Labels ───────────────────────────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Apr 2027" for a `YYYY-MM-DD` date. */
export function longShortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "15, 17 and 19 Dec" · "30 Dec and 2 Jan" · "8 days between 15 Dec and 30 Jan". */
export function listShortDates(dates: readonly string[]): string {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return '';
  const part = (date: string) => {
    const [, m, d] = date.split('-').map(Number);
    return { day: d, month: MONTHS[m - 1] };
  };
  if (sorted.length > 5) {
    const a = part(sorted[0]);
    const b = part(sorted[sorted.length - 1]);
    return `${sorted.length} days between ${a.day} ${a.month} and ${b.day} ${b.month}`;
  }
  const items = sorted.map(part);
  const words = items.map((item, i) =>
    i === items.length - 1 || items[i + 1].month !== item.month
      ? `${item.day} ${item.month}`
      : String(item.day),
  );
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** "Aarav Patel" → "Aarav P." */
export function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  // First code point, so an emoji or astral letter is never cut in half.
  const initial = String.fromCodePoint(parts[parts.length - 1].codePointAt(0) ?? 0x3f);
  return parts.length > 1 ? `${parts[0]} ${initial}.` : parts[0];
}

/** "Aarav P., Neha S., Kabir M. and 2 more" */
export function namesPhrase(names: readonly string[], max = 3): string {
  return joinNames([...new Set(names)].map(shortName), max);
}

/**
 * `namesPhrase` for the bookings a block would cancel, with "(staff)" after a staff member's own
 * booking (ADR-017, open item 35): "Ananya R. and Ravi K. (staff)".
 */
export function bookersPhrase(
  bookings: ReadonlyArray<{ student_name: string; booked_by_staff: boolean }>,
  max = 3,
): string {
  const labels = bookings.map(
    (b) => `${shortName(b.student_name)}${b.booked_by_staff ? ' (staff)' : ''}`,
  );
  return joinNames([...new Set(labels)], max);
}

function joinNames(unique: readonly string[], max: number): string {
  if (unique.length <= max) {
    return unique.length <= 1
      ? (unique[0] ?? '')
      : `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  }
  return `${unique.slice(0, max).join(', ')} and ${unique.length - max} more`;
}

/** "4:00 – 6:00 PM" (one AM/PM when both match) for two ISO timestamps. */
export function compactRange(startIso: string, endIso: string): string {
  const a = formatTime(startIso);
  const b = formatTime(endIso);
  const [aTime, aMer] = a.split(' ');
  const [, bMer] = b.split(' ');
  return aMer === bMer ? `${aTime} – ${b}` : `${a} – ${b}`;
}

/** Same as `compactRange` for `HH:MM` wall-clock times. */
export function compactHhmmRange(start: string, end: string): string {
  const day = '2026-01-01';
  return compactRange(istDateTime(day, start), istDateTime(day, end));
}

/**
 * When the clash check says the block can't be saved (it overlaps another block), the button says
 * why instead: 'Overlaps the "Practice" block' / "Overlaps 3 other blocks".
 */
export function conflictButtonLabel(conflicts: readonly BlockConflict[]): string {
  if (conflicts.length === 0) return "These times can't be blocked";
  const reasons = [...new Set(conflicts.map((c) => c.reason))];
  if (reasons.length === 1) return `Overlaps the “${reasons[0]}” block`;
  return `Overlaps ${conflicts.length} other blocks`;
}

/** The preview says saving would be refused (`can_create` / `can_update` false, or overlaps). */
export function previewRefuses(
  preview:
    { can_create?: boolean; can_update?: boolean; block_conflicts: BlockConflict[] } | undefined,
): boolean {
  if (!preview) return false;
  return (
    preview.can_create === false ||
    preview.can_update === false ||
    preview.block_conflicts.length > 0
  );
}

/** The outcome-named button: "Block & cancel 5 bookings" or "Block court(s)" when nobody booked. */
export function blockButtonLabel(preview: BlockPreview | undefined, courtCount: number): string {
  if (preview && previewRefuses(preview)) return conflictButtonLabel(preview.block_conflicts);
  const count = preview?.affected_bookings_count ?? 0;
  if (count > 0) return `Block & cancel ${count} ${count === 1 ? 'booking' : 'bookings'}`;
  return courtCount > 1 ? 'Block courts' : 'Block court';
}

/** "max 6 months" for the series limit in days (183 → 6 months). */
export function seriesLimitLabel(days: number): string {
  if (days >= 60) return `${Math.round(days / 30.4)} months`;
  if (days % 7 === 0) return `${days / 7} weeks`;
  return `${days} days`;
}

/* ───────────────────────────── Reason ───────────────────────────── */

/**
 * Longest block reason (backend `BLOCK_REASON_MAX_LENGTH`, decision H22): it is shown in tight
 * spaces (the slot, the card tag, the email subject line), so it stays short.
 */
export const BLOCK_REASON_MAX_LENGTH = 120;

/**
 * The reason exactly as the API stores it (backend `clean_block_reason`): Unicode line and
 * paragraph separators break a line like a newline, then `cleanReason` (runs of line breaks and
 * tabs become one space, direction and control characters go, spaces and invisible characters are
 * trimmed from both ends).
 */
export function cleanBlockReason(text: string): string {
  return cleanReason(text.replace(/[\u2028\u2029]/gu, '\n'));
}

/**
 * What is wrong with a block reason, in the API's terms (R1: a reason is required), or undefined.
 * Counted like the server: characters (code points) after cleaning, so an emoji counts once and
 * spaces at the ends don't count; a reason must have at least one character a student can see.
 */
export function blockReasonError(text: string): string | undefined {
  if (/\p{Cs}/u.test(text)) return 'Write the reason as plain text.';
  const reason = cleanBlockReason(text);
  if (visibleLength(reason) === 0) return 'Write the reason students will see.';
  if (charLength(reason) > BLOCK_REASON_MAX_LENGTH) {
    return `Keep the reason to ${BLOCK_REASON_MAX_LENGTH} characters or fewer.`;
  }
  return undefined;
}

/** "37 of 120 characters", counted like the server. */
export function reasonCounter(text: string): string {
  return `${charLength(cleanBlockReason(text))} of ${BLOCK_REASON_MAX_LENGTH} characters`;
}

/**
 * Sent as the reason of a clash check (`POST /admin/blocks/preview`). The API validates the
 * preview body like a create, so a blank reason would be refused (`400 INVALID_BLOCK_RANGE` on
 * `reason`), but the reason never changes who is affected and the preview stores nothing. The
 * typed reason is checked on its own, before saving.
 */
export const PREVIEW_REASON = 'Clash check';

/* ───────────────────────────── Draft ───────────────────────────── */

export interface BlockDraft {
  venueIds: number[];
  firstDay: string;
  start: string;
  end: string;
  repeat: boolean;
  weekdays: Weekday[];
  until: string;
  reason: string;
}

export interface BlockRules {
  today: string;
  maxSeriesDays: number;
  granularity: number;
  opening: string;
  closing: string;
}

/**
 * Minutes since midnight of `now` on the server's `today` (IST): -1 when unknown or on an earlier
 * day (before opening), a whole day when on a later day (after closing).
 */
function minutesIntoToday(today: string, now: string | undefined): number {
  if (now === undefined || toIstDateString(now) < today) return -1;
  if (toIstDateString(now) > today) return 24 * 60;
  return hhmmToMinutes(toIstTimeString(now));
}

/**
 * A new block is one hour long, at the next whole hour that has not started yet today within the
 * opening hours (12:20 → 1–2 PM; before opening, at opening time). When no such hour is left
 * before closing it starts tomorrow at opening time (16 Dec 2026 decision), so the form never
 * opens on a block that has started or ended. `now` is the server's time. Opening hours shorter
 * than an hour give the whole day.
 */
export function initialDraft(rules: BlockRules, now?: string): BlockDraft {
  const open = hhmmToMinutes(rules.opening);
  const close = hhmmToMinutes(rules.closing);
  const length = Math.min(60, close - open);
  const clock = minutesIntoToday(rules.today, now);
  const nextHour = clock < open ? open : (Math.floor(clock / 60) + 1) * 60;
  const fitsToday = nextHour + length <= close;
  const firstDay = fitsToday ? rules.today : addDays(rules.today, 1);
  const start = fitsToday ? nextHour : open;
  const end = start + length;
  return {
    venueIds: [],
    firstDay,
    start: minutesToHhmm(start),
    end: minutesToHhmm(end),
    repeat: false,
    weekdays: [weekdayOf(firstDay)],
    until: addDays(firstDay, 27),
    reason: '',
  };
}

export interface DraftErrors {
  courts?: string;
  firstDay?: string;
  times?: string;
  weekdays?: string;
  until?: string;
  reason?: string;
}

/**
 * The last day a series may reach; '' while the first day is empty (clearing it must not crash).
 * Same rule as the API (api-design.md `to_date - from_date <= max_block_series_days`): up to
 * `maxSeriesDays` days after the first day. It used to stop one day earlier (raters, 22 Dec 2026).
 */
export function lastAllowedDay(draft: Pick<BlockDraft, 'firstDay'>, rules: BlockRules): string {
  if (!draft.firstDay) return '';
  return addDays(draft.firstDay, rules.maxSeriesDays);
}

/** Problems that stop a preview (everything but the reason) plus the reason for saving. */
export function validateDraft(draft: BlockDraft, rules: BlockRules): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.venueIds.length === 0) errors.courts = 'Pick at least one court.';
  if (!draft.firstDay) errors.firstDay = 'Pick the first day.';
  else if (draft.firstDay < rules.today) errors.firstDay = "The first day can't be in the past.";
  if (!draft.start || !draft.end) errors.times = 'Pick a start and an end time.';
  else if (hhmmToMinutes(draft.start) >= hhmmToMinutes(draft.end)) {
    errors.times = 'The end time must be after the start time.';
  } else if (
    hhmmToMinutes(draft.start) % rules.granularity !== 0 ||
    hhmmToMinutes(draft.end) % rules.granularity !== 0
  ) {
    errors.times = `Use ${rules.granularity}-minute steps (for example 4:00 or 4:${rules.granularity}).`;
  }
  if (draft.repeat) {
    if (draft.weekdays.length === 0) errors.weekdays = 'Pick at least one day of the week.';
    if (!draft.until) errors.until = 'Pick the last day.';
    else if (draft.firstDay && draft.until < draft.firstDay) {
      errors.until = 'The last day must be after the first day.';
    } else if (draft.firstDay && draft.until > lastAllowedDay(draft, rules)) {
      errors.until = `Up to ${seriesLimitLabel(rules.maxSeriesDays)} ahead. Pick an earlier day.`;
    }
  }
  const reasonError = blockReasonError(draft.reason);
  if (reasonError) errors.reason = reasonError;
  return errors;
}

/** True when the courts, days and times are complete enough for a clash check. */
export function canPreview(errors: DraftErrors): boolean {
  return !errors.courts && !errors.firstDay && !errors.times && !errors.weekdays && !errors.until;
}

export function toBlockInput(draft: BlockDraft): BlockInput {
  const base = {
    venue_ids: [...draft.venueIds].sort((a, b) => a - b),
    start_time: draft.start,
    end_time: draft.end,
    reason: cleanBlockReason(draft.reason),
  };
  return draft.repeat
    ? {
        ...base,
        recurrence: {
          weekdays: [...draft.weekdays].sort(),
          from_date: draft.firstDay,
          to_date: draft.until,
        },
      }
    : { ...base, dates: [draft.firstDay] };
}

/** The clash check body: the same as saving, with `PREVIEW_REASON` (see there) as the reason. */
export function toPreviewInput(draft: BlockDraft): BlockInput {
  return { ...toBlockInput(draft), reason: PREVIEW_REASON };
}

/* ───────────────────────────── Grouping rows into cards ───────────────────────────── */

export interface BlockGroup {
  key: string;
  rows: Block[];
  /** Rows of the next day the group covers (one per court). */
  nextRows: Block[];
  courts: Array<{ venueId: number; sport: string; name: string }>;
  dates: string[];
  start: string;
  end: string;
  reason: string;
  groupId: string | null;
  isSeries: boolean;
  /**
   * Every day `scope=series` removes or changes: the API acts on every row of the recurrence
   * group not ended yet (`_target_rows`), the days on the group's other cards (moved on their
   * own) included. The card's own days for a one-off block.
   */
  seriesDates: string[];
  /** The rows behind `seriesDates`, in date order (a one-off block: its own rows). */
  seriesIds: string[];
  weekdays: Weekday[];
  until: string;
  /** Undefined when the API doesn't send the count. */
  cancelledStudents: number | undefined;
}

/**
 * One card per recurrence group, split further if a single day of the series was edited to a
 * different time or reason. A one-off block on several courts has no `recurrence_group_id` (the
 * API gives one to repeating blocks only), so its rows are one card when one save made them: the
 * same date, time and reason, created within `ONE_SAVE_MS` of each other. The API stamps each
 * row as it inserts it (`created_at` differs by microseconds within one save), so equal
 * timestamps can't be required.
 */
/** Rows of one save are inserted within this long of each other (in practice microseconds). */
const ONE_SAVE_MS = 2_000;

export function groupBlocks(blocks: readonly Block[]): BlockGroup[] {
  const groups = new Map<string, Block[]>();
  const add = (key: string, block: Block) => groups.set(key, [...(groups.get(key) ?? []), block]);
  const oneOffs = new Map<string, Block[]>();
  const ofSeries = new Map<string, Block[]>();
  for (const block of blocks) {
    if (block.recurrence_group_id) {
      const rows = ofSeries.get(block.recurrence_group_id) ?? [];
      ofSeries.set(block.recurrence_group_id, [...rows, block]);
    }
  }
  for (const block of blocks) {
    const start = toIstTimeString(block.start_time);
    const end = toIstTimeString(block.end_time);
    if (block.recurrence_group_id) {
      add(`${block.recurrence_group_id}|${start}|${end}|${block.reason}`, block);
    } else {
      const same = `${block.block_date}|${start}|${end}|${block.reason}`;
      oneOffs.set(same, [...(oneOffs.get(same) ?? []), block]);
    }
  }
  // Same day, time and reason: split into saves wherever the rows are further apart in time.
  for (const [same, rows] of oneOffs) {
    const byCreation = [...rows].sort(
      (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
    );
    let key = '';
    let previous = Number.NEGATIVE_INFINITY;
    for (const block of byCreation) {
      const at = Date.parse(block.created_at);
      if (!key || at - previous > ONE_SAVE_MS) key = `once|${block.created_at}|${same}`;
      previous = at;
      add(key, block);
    }
  }
  return [...groups.entries()]
    .map(([key, rows]): BlockGroup => {
      const sorted = [...rows].sort(
        (a, b) => Date.parse(a.start_time) - Date.parse(b.start_time) || a.venue_id - b.venue_id,
      );
      const dates = [...new Set(sorted.map((r) => r.block_date))].sort();
      const courts = new Map<number, { venueId: number; sport: string; name: string }>();
      for (const r of sorted) {
        courts.set(r.venue_id, { venueId: r.venue_id, sport: r.sport_name, name: r.venue_name });
      }
      const counts = sorted
        .map((r) => r.students_notified)
        .filter((n): n is number => n !== undefined);
      return {
        key,
        rows: sorted,
        nextRows: sorted.filter((r) => r.block_date === dates[0]),
        courts: [...courts.values()],
        dates,
        start: toIstTimeString(sorted[0].start_time),
        end: toIstTimeString(sorted[0].end_time),
        reason: sorted[0].reason,
        groupId: sorted[0].recurrence_group_id,
        isSeries: dates.length > 1,
        ...seriesOf(sorted, ofSeries),
        weekdays: [...new Set(dates.map(weekdayOf))].sort(),
        until: dates[dates.length - 1],
        cancelledStudents: counts.length ? counts.reduce((a, b) => a + b, 0) : undefined,
      };
    })
    .sort((a, b) => Date.parse(a.rows[0].start_time) - Date.parse(b.rows[0].start_time));
}

/** `seriesDates` and `seriesIds` of a card: every row of its recurrence group in the list. */
function seriesOf(
  rows: Block[],
  ofSeries: Map<string, Block[]>,
): Pick<BlockGroup, 'seriesDates' | 'seriesIds'> {
  const id = rows[0].recurrence_group_id;
  const all = [...((id && ofSeries.get(id)) || rows)].sort(
    (a, b) => Date.parse(a.start_time) - Date.parse(b.start_time) || a.venue_id - b.venue_id,
  );
  return {
    seriesDates: [...new Set(all.map((r) => r.block_date))].sort(),
    seriesIds: all.map((r) => r.id),
  };
}

/** "Badminton · Court 1, Court 2" (sports separated by " · "). */
export function courtsLabel(courts: BlockGroup['courts']): string {
  const bySport = new Map<string, string[]>();
  for (const c of courts) bySport.set(c.sport, [...(bySport.get(c.sport) ?? []), c.name]);
  return [...bySport.entries()]
    .map(([sport, names]) => `${sport} · ${names.join(', ')}`)
    .join(' · ');
}

/* ───────────────────────────── Errors ───────────────────────────── */

/**
 * Error text for block requests. An overlap (409 SLOT_UNAVAILABLE) gets the error-handling.md
 * sentence; the server's copy is already plain for bad ranges and validation, and the generic
 * copy would lose that detail.
 */
export function blockErrorText(error: unknown): string {
  if (isApiError(error, 'SLOT_UNAVAILABLE')) {
    return getErrorMessage(error, { context: 'blockSave' });
  }
  if (
    isApiError(error) &&
    ['INVALID_BLOCK_RANGE', 'VALIDATION_ERROR'].includes(error.code) &&
    error.message
  ) {
    return error.message;
  }
  return getErrorMessage(error);
}

/**
 * A clash check that failed for a reason asking again can mend: the server's side (5xx), no
 * answer (offline, timed out) or too many requests. A refusal of the times themselves (a block in
 * the past, a bad range: other 4xx) gets the same answer again, so it has no Try again (F-02).
 */
export function checkCanRetry(error: unknown): boolean {
  if (!error) return false;
  if (!isApiError(error)) return true;
  return error.status === 0 || error.status >= 500 || [408, 429].includes(error.status);
}

/**
 * The body of an edit: only the fields that differ from the card. The API keeps each row's own
 * value for a field left out, so renaming a series never moves a day that was moved on its own.
 */
export function editChanges(
  group: Pick<BlockGroup, 'start' | 'end' | 'reason'>,
  edit: { start: string; end: string; reason: string },
): Omit<BlockUpdateInput, 'confirm'> {
  const changes: Omit<BlockUpdateInput, 'confirm'> = {};
  if (edit.start !== group.start) changes.start_time = edit.start;
  if (edit.end !== group.end) changes.end_time = edit.end;
  const reason = cleanBlockReason(edit.reason);
  if (reason !== group.reason) changes.reason = reason;
  return changes;
}

/**
 * Which days an edit or a removal acts on: the card's first day ("Only Mon 28 Dec"), every day of
 * the card ("Every day on this card"), or every day of its series, other cards included ("The
 * whole series"). One rule for every card (review of #354, round 5): no card is taken for "the
 * series" by guessing which one holds the original days (round 4 took the one with the most
 * days, and once the moved days outnumbered the rest it changed the untouched days too and
 * called them "changed on their own"; staff-r4-2, r4-4, r4-5).
 */
export type ScopeChoice = 'day' | 'all' | 'series';

/** A series whose days are on more than one card (some moved to another time or reason). */
function isSplit(group: BlockGroup): boolean {
  return group.groupId !== null && group.seriesIds.length > group.rows.length;
}

/**
 * The choices a card offers, in order, each with the number of days the server will act on.
 * None for a one-off block. A series on one card: "Only <first day>" and "Every day in this series
 * (N days)". A split series, on each of its cards: "Only <first day>" (and "Every day on this card
 * (N days)" when the card has more than one), and "The whole series (M days, including K on other
 * cards)", the only one that sends `scope=series`.
 */
export function scopeOptions(
  group: BlockGroup,
): Array<{ value: ScopeChoice; label: string; days: number }> {
  const split = isSplit(group);
  if (!group.isSeries && !split) return [];
  const days = group.dates.length;
  const options: Array<{ value: ScopeChoice; label: string; days: number }> = [
    { value: 'day', label: `Only ${formatDate(group.dates[0])}`, days: 1 },
  ];
  if (group.isSeries) {
    options.push({
      value: 'all',
      label: split
        ? `Every day on this card (${days} days)`
        : `Every day in this series (${days} days)`,
      days,
    });
  }
  if (split) {
    const all = group.seriesDates.length;
    const elsewhere = group.seriesDates.filter((d) => !group.dates.includes(d)).length;
    options.push({
      value: 'series',
      label: `The whole series (${all} days${elsewhere ? `, including ${elsewhere} on other cards` : ''})`,
      days: all,
    });
  }
  return options;
}

/** Edit starts on the card's own days ("Every day …" when it has several), never a split series. */
export function defaultEditChoice(group: BlockGroup): ScopeChoice {
  return group.isSeries ? 'all' : 'day';
}

/**
 * What "Remove" sends: the rows of `targetsFor`, except that a whole series lists every row of the
 * card as an anchor, in order, so a series is still removed when its first row is already gone
 * (another Admin removed only that day; the API answers 404 for a missing anchor). Then the rows
 * of the series' other cards: the API removes them with the rest, so one of them still anchors the
 * removal if the card's rows are all gone (round 3b).
 */
export function removalTargetsFor(
  group: BlockGroup,
  choice: ScopeChoice,
): { ids: string[]; scope: BlockScope } {
  const target = targetsFor(group, choice);
  if (target.scope !== 'series') return target;
  const own = group.rows.map((r) => r.id);
  return { ids: [...own, ...group.seriesIds.filter((id) => !own.includes(id))], scope: 'series' };
}

/**
 * Which rows/scope an edit or a removal sends for a card (see `scopeOptions`). `series` only for
 * "The whole series", or "Every day in this series" on a series that is all on this card. Anything
 * else sends the card's rows one by one, even when they belong to a series: with `series` the API
 * acts on every day of the series still to come (review of #354, round 3, staff-r2-5; round 5).
 */
export function targetsFor(
  group: BlockGroup,
  choice: ScopeChoice,
): { ids: string[]; scope: BlockScope } {
  const own = { ids: group.rows.map((r) => r.id), scope: 'single' as const };
  if (choice === 'series' && group.groupId !== null) {
    return { ids: [group.rows[0].id], scope: 'series' };
  }
  if (!group.isSeries) return own;
  if (choice === 'all') return isSplit(group) ? own : { ids: [group.rows[0].id], scope: 'series' };
  return { ids: group.nextRows.map((r) => r.id), scope: 'single' };
}
