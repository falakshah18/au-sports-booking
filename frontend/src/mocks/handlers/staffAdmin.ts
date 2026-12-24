/**
 * Staff configuration (api-design.md "Block Courts", "Booking Rules", "Staff & Roles", "Activity
 * Log"). Owner: the blocks / staff / settings / audit pages.
 *
 * Guards: requireStaff('<PERMISSION>') → 403 FORBIDDEN_ROLE, checkCsrf(request) on mutations,
 * an Activity log row (with before/after in `details`) after every mutation.
 *
 * These answer like the real API (#89; staffSetup.contract.test.ts checks it):
 * - Block courts (#232, #235): every bad value is 400 INVALID_BLOCK_RANGE with `details.field`
 *   (the reason too, also in the clash preview, H22); only repeating blocks get a
 *   `recurrence_group_id`; an edit keeps each row's own value for a field it leaves out; an
 *   overlap with another block on the same court is 409 SLOT_UNAVAILABLE; previews
 *   (POST /admin/blocks/preview, PATCH /admin/blocks/{id} with confirm=false) write nothing and
 *   report overlapping blocks (`can_create` / `can_update`, `block_conflicts`).
 * - Booking rules (#69): the ranges of settings_rules.py (G24), `details.field_errors`, the API's
 *   warnings.
 * - Rules & regulations (#89): `GET`/`POST /admin/terms`, versioned (no rule is locked since #291).
 */
import { http, HttpResponse } from 'msw';
import { BLOCK_REASON_MAX_LENGTH, cleanBlockReason } from '@/features/blocks/blockModel';
import type {
  AddStaffInput,
  AffectedBooking,
  AuditEntry,
  Block,
  BlockConflict,
  BlockCreated,
  BlockDeleted,
  BlockPreview,
  BlockRecurrence,
  BlockSeries,
  BlockUpdated,
  BlockUpdatePreview,
  Settings,
  SettingsPatch,
  StaffMember,
  StaffRole,
  UpdateStaffInput,
  Venue,
  Weekday,
} from '@/lib/api/types';
import { isStaffRole, STAFF_ROLES } from '@/lib/api/types';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { charLength, cleanName, visibleLength } from '@/lib/text';
import {
  addDays,
  formatDate,
  hhmmToMinutes,
  istDateTime,
  istWeekday,
  toIstDateString,
  toIstTimeString,
} from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import {
  db,
  isStaffBooking,
  logAudit,
  newId,
  type DbBlock,
  type DbBooking,
  type DbUser,
} from '../db';
import { cancelByOffice, findSport, findUser, findVenue } from '../rules';
import { api, apiError, checkCsrf, csvFile, guardCell, paginate, readJson } from '../utils';
import { requireAdmin as requireStaff } from './adminGuard';
import { adminMockTerms, currentMockTerms, editableMockRules, publishMockTerms } from '../terms';
import { exportFilename } from './exportFilename';

/* ───────────────────────────── Helpers ───────────────────────────── */

const ts = (iso: string) => Date.parse(iso);
const nowMs = () => mockNow().getTime();
const isInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_LABEL: Record<StaffRole, string> = {
  super_admin: 'Super admin',
  admin: 'Admin',
};
const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_SHORT = [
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

function audit(
  user: DbUser,
  action: string,
  targetType: string,
  targetId: string | number,
  summary: string,
  details: AuditEntry['details'] = {},
) {
  logAudit({
    actor_id: user.id,
    actor_name: user.full_name ?? user.email,
    actor_role: user.role, // the role at the time (G32)
    action_type: action,
    target_type: targetType,
    target_id: String(targetId),
    summary,
    details,
    created_at: mockNow().toISOString(),
  });
}

/** "Aarav Patel" -> "Aarav P." */
function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

const nameOf = (user: DbUser) => user.full_name ?? user.email;

function validation(message: string) {
  return apiError(422, 'VALIDATION_ERROR', message);
}

/** Published privacy notices (`db.privacyVersions`, the API's `privacy_versions`), oldest first. */
function adminMockPrivacy() {
  const row = db.privacyVersions.at(-1);
  return row
    ? { ...row }
    : { version: 'built-in', body: null, published_at: null, published_by_name: null };
}

/** Backend `TERMS_VERSION_CHANGED_MESSAGE` (app/services/admin_terms.py). */
const TERMS_VERSION_CHANGED_MESSAGE =
  'Someone else published new rules since you opened this page. Reload to see them; your changes stay in the editor.';

/** Backend `ONLY_LOCKED_RULES_MESSAGE` (app/schemas/terms.py). */
const ONLY_LOCKED_RULES_MESSAGE = 'Write at least one rule.';

/** `POST /admin/terms` rules (backend `clean_rule`): 1 to 40 rules of plain text, 1 to 500 characters each. */
function termsRulesProblem(rules: unknown): Response | null {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 40) {
    return validation('Send between 1 and 40 rules.');
  }
  for (const rule of rules) {
    if (typeof rule !== 'string') return validation('Write the rules as plain text.');
    if (/[\u202a-\u202e\u2066-\u2069\p{Cs}]/u.test(rule) || /\p{Cc}/u.test(cleanName(rule))) {
      return validation('Write the rules as plain text.');
    }
    const text = cleanName(rule);
    if (!text) return validation('Write each rule as a sentence, or remove the empty line.');
    if (charLength(text) > 500) return validation('Keep each rule to 500 characters or fewer.');
  }
  return null;
}

/**
 * The API's request models forbid unknown keys (`extra="forbid"`): any other key is a `422`, and
 * a body that is not a JSON object is too.
 */
function strictBody(body: unknown, allowed: readonly string[]): Response | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return validation('Send a JSON object.');
  }
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  return extra === undefined ? null : validation(`Unknown field: ${extra}.`);
}

/** A query parameter sent twice is a `422`: FastAPI would read only the last value. */
function repeatedParam(request: Request, name: string): Response | null {
  return new URL(request.url).searchParams.getAll(name).length > 1
    ? validation(`Send ${name} only once.`)
    : null;
}

function venueLabel(venue: Venue): string {
  return `${findSport(venue.sport_id)?.name ?? 'Unknown sport'} ${venue.name}`;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Booking rules wording for bookings that keep their times after the slots change (backend
 * `bookings_keep_times_warning`): "12 bookings later today keep their original times.", or
 * "upcoming" when some are on a later day. Null when none.
 */
function keepTimesWarning(bookings: DbBooking[]): string | null {
  if (bookings.length === 0) return null;
  const n = bookings.length;
  const noun = n === 1 ? 'booking' : 'bookings';
  const verb = n === 1 ? 'keeps its' : 'keep their';
  const today = mockToday();
  return bookings.every((b) => b.booking_date <= today)
    ? `${n} ${noun} later today ${verb} original times.`
    : `${n} upcoming ${noun} ${verb} original times.`;
}

/* ───────────────────────────── Blocks ───────────────────────────── */

const BLOCK_CREATE_KEYS = ['venue_ids', 'start_time', 'end_time', 'reason', 'dates', 'recurrence'];
const BLOCK_UPDATE_KEYS = ['start_time', 'end_time', 'reason', 'confirm'];
const MAX_VENUES = 50;
const MAX_DATES = 31;
const MAX_BLOCK_ROWS = 2000;
const MAX_PREVIEW_BOOKINGS = 200;
const ENDED_MESSAGE = 'That block has already ended, so it can no longer be changed.';

/** `400 INVALID_BLOCK_RANGE` with `details.field`: every bad value (never a 422) is this. */
function invalidBlock(field: string, message: string) {
  return apiError(400, 'INVALID_BLOCK_RANGE', message, { field });
}

/** "13 Dec 2026" (the API's `%d %b %Y`). */
function dayMonthYear(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d} ${MONTH_SHORT[Number(m) - 1]} ${y}`;
}

/** The JSON types the API's request models check: a wrong type or an unknown key is a 422. */
function blockBodyProblem(input: Record<string, unknown>, creating: boolean): Response | null {
  const strict = strictBody(input, creating ? BLOCK_CREATE_KEYS : BLOCK_UPDATE_KEYS);
  if (strict) return strict;
  const text = (key: string, required: boolean) =>
    required
      ? typeof input[key] === 'string'
      : input[key] == null || typeof input[key] === 'string';
  if (creating) {
    if (!Array.isArray(input.venue_ids) || !input.venue_ids.every(isInt)) {
      return validation('venue_ids must be a list of court ids.');
    }
    if (!text('start_time', true) || !text('end_time', true) || !text('reason', true)) {
      return validation('start_time, end_time and reason must be text.');
    }
    const dates = input.dates;
    if (
      dates != null &&
      (!Array.isArray(dates) || !dates.every((d) => typeof d === 'string' && ISO_DATE.test(d)))
    ) {
      return validation('dates must be a list of dates.');
    }
    const rec = input.recurrence as Record<string, unknown> | null | undefined;
    if (rec != null) {
      if (
        typeof rec !== 'object' ||
        Array.isArray(rec) ||
        strictBody(rec, ['weekdays', 'from_date', 'to_date']) ||
        !Array.isArray(rec.weekdays) ||
        !rec.weekdays.every(isInt) ||
        typeof rec.from_date !== 'string' ||
        !ISO_DATE.test(rec.from_date) ||
        typeof rec.to_date !== 'string' ||
        !ISO_DATE.test(rec.to_date)
      ) {
        return validation('recurrence must be { weekdays, from_date, to_date }.');
      }
    }
    return null;
  }
  if (!text('start_time', false) || !text('end_time', false) || !text('reason', false)) {
    return validation('start_time, end_time and reason must be text.');
  }
  if (input.confirm !== undefined && typeof input.confirm !== 'boolean') {
    return validation('confirm must be true or false.');
  }
  return null;
}

/** An `HH:MM` on the block granularity, or the API's 400 for `field`. */
function blockTime(value: string, field: string): string | Response {
  if (!HHMM.test(value)) return invalidBlock(field, 'Use a time like 16:00 (24-hour, HH:MM).');
  const step = db.settings.block_granularity_mins;
  if (hhmmToMinutes(value) % step !== 0) {
    return invalidBlock(field, `Blocks start and end on a multiple of ${step} minutes.`);
  }
  return value;
}

/** The reason as the API stores it (`clean_block_reason`), or its 400 on `reason` (H22). */
function blockReason(value: string): string | Response {
  if (/\p{Cs}/u.test(value)) return invalidBlock('reason', 'Write the reason as plain text.');
  const reason = cleanBlockReason(value);
  if (visibleLength(reason) === 0) return invalidBlock('reason', 'Give a reason for the block.');
  if (charLength(reason) > BLOCK_REASON_MAX_LENGTH) {
    return invalidBlock(
      'reason',
      `Keep the reason to ${BLOCK_REASON_MAX_LENGTH} characters or fewer.`,
    );
  }
  return reason;
}

interface BlockPlan {
  venues: Venue[];
  dates: string[];
  start: string;
  end: string;
  reason: string;
  recurrence: BlockRecurrence | null;
}

const endPassed = (date: string, end: string) => ts(istDateTime(date, end)) <= nowMs();

/**
 * A create (or create preview) body checked in the API's order (`plan_blocks`): courts, times,
 * reason, dates or recurrence, the row cap, then unknown courts (404).
 */
function planBlocks(input: Record<string, unknown>): BlockPlan | Response {
  const venueIds = input.venue_ids as number[];
  if (
    venueIds.length < 1 ||
    venueIds.length > MAX_VENUES ||
    new Set(venueIds).size !== venueIds.length
  ) {
    return invalidBlock('venue_ids', `Pick 1 to ${MAX_VENUES} different courts.`);
  }
  const start = blockTime(input.start_time as string, 'start_time');
  if (start instanceof Response) return start;
  const end = blockTime(input.end_time as string, 'end_time');
  if (end instanceof Response) return end;
  if (hhmmToMinutes(start) >= hhmmToMinutes(end)) {
    return invalidBlock('end_time', 'The block must end after it starts.');
  }
  const reason = blockReason(input.reason as string);
  if (reason instanceof Response) return reason;
  const today = mockToday();
  const given = input.dates as string[] | null | undefined;
  const rec = input.recurrence as BlockRecurrence | null | undefined;
  let dates: string[];
  if (given != null && rec == null) {
    if (given.length < 1 || given.length > MAX_DATES || new Set(given).size !== given.length) {
      return invalidBlock('dates', `Pick 1 to ${MAX_DATES} different dates.`);
    }
    if (given.some((d) => d < today))
      return invalidBlock('dates', "A block can't be on a past date.");
    if (given.some((d) => endPassed(d, end))) {
      return invalidBlock('dates', 'That block has already ended today.');
    }
    dates = [...given].sort();
  } else if (rec != null && given == null) {
    const weekdays = rec.weekdays;
    if (
      weekdays.length === 0 ||
      new Set(weekdays).size !== weekdays.length ||
      weekdays.some((w) => w < 0 || w > 6)
    ) {
      return invalidBlock(
        'recurrence.weekdays',
        'Pick each weekday once, from 0 (Mon) to 6 (Sun).',
      );
    }
    if (rec.from_date < today) {
      return invalidBlock('recurrence.from_date', "A repeating block can't start in the past.");
    }
    if (rec.to_date < rec.from_date) {
      return invalidBlock('recurrence.to_date', "The last date can't be before the first.");
    }
    const max = db.settings.max_block_series_days;
    const span = (ts(`${rec.to_date}T00:00:00Z`) - ts(`${rec.from_date}T00:00:00Z`)) / 86_400_000;
    if (span > max) {
      return invalidBlock(
        'recurrence.to_date',
        `A repeating block can end at most ${max} days after its first day.`,
      );
    }
    dates = [];
    for (let d = rec.from_date; d <= rec.to_date; d = addDays(d, 1)) {
      if (weekdays.includes(istWeekday(istDateTime(d, '12:00')) as Weekday) && !endPassed(d, end)) {
        dates.push(d);
      }
    }
    if (dates.length === 0) {
      return invalidBlock('recurrence.weekdays', 'No date in that range falls on those weekdays.');
    }
  } else {
    return invalidBlock('dates', 'Send either dates or a recurrence, not both and not neither.');
  }
  if (venueIds.length * dates.length > MAX_BLOCK_ROWS) {
    return invalidBlock('venue_ids', `That would create more than ${MAX_BLOCK_ROWS} blocks.`);
  }
  const venues: Venue[] = [];
  for (const id of [...venueIds].sort((a, b) => a - b)) {
    const venue = findVenue(id);
    if (!venue) return apiError(404, 'NOT_FOUND', "We couldn't find one of those courts.");
    venues.push(venue);
  }
  return { venues, dates, start, end, reason, recurrence: rec ?? null };
}

/** The series a row belongs to, derived from its group's rows (null for a one-off block). */
function seriesOf(row: DbBlock): BlockSeries | null {
  if (!row.recurrence_group_id) return null;
  const rows = db.blocks.filter((b) => b.recurrence_group_id === row.recurrence_group_id);
  const dates = rows.map((b) => b.block_date).sort();
  return {
    weekdays: [...new Set(dates.map((d) => istWeekday(istDateTime(d, '12:00'))))].sort(),
    first_date: dates[0],
    last_date: dates[dates.length - 1],
    remaining: rows.filter((b) => ts(b.end_time) > nowMs()).length,
  };
}

/** Each booking a block save cancelled remembers its block row (`cancelled_by_block_id`, G39). */
function markCancelledBy(bookings: DbBooking[], rows: DbBlock[]) {
  for (const booking of bookings) {
    const row = rows.find(
      (r) => r.venue_id === booking.venue_id && r.block_date === booking.booking_date,
    );
    booking.cancelled_by_block_id = row?.id ?? null;
  }
}

function toBlock(row: DbBlock): Block {
  const venue = findVenue(row.venue_id);
  const start = ts(row.start_time);
  const end = ts(row.end_time);
  const cancelled = db.bookings.filter(
    (b) =>
      b.venue_id === row.venue_id &&
      b.status === 'CANCELLED_BY_ADMIN' &&
      b.cancellation_reason === row.reason &&
      ts(b.start_time) < end &&
      ts(b.end_time) > start,
  );
  return {
    id: row.id,
    venue_id: row.venue_id,
    venue_name: venue?.name ?? 'Unknown court',
    sport_id: venue?.sport_id ?? 0,
    sport_name: venue ? (findSport(venue.sport_id)?.name ?? '') : '',
    block_date: row.block_date,
    start_time: row.start_time,
    end_time: row.end_time,
    reason: row.reason,
    recurrence_group_id: row.recurrence_group_id,
    series: seriesOf(row),
    created_by_name: row.created_by_name,
    created_at: row.created_at,
    students_notified: new Set(cancelled.map((b) => b.user_id)).size,
  };
}

/** An existing block on `venueId` overlapping `[start, end)` (ISO timestamps). */
function overlappingBlock(
  venueId: number,
  start: string,
  end: string,
  excludeIds: ReadonlySet<string> = new Set(),
): DbBlock | undefined {
  return db.blocks.find(
    (b) =>
      !excludeIds.has(b.id) &&
      b.venue_id === venueId &&
      ts(b.start_time) < ts(end) &&
      ts(b.end_time) > ts(start),
  );
}

function toConflict(row: DbBlock): BlockConflict {
  return {
    block_id: row.id,
    venue_id: row.venue_id,
    venue_name: findVenue(row.venue_id)?.name ?? '',
    block_date: row.block_date,
    start_time: row.start_time,
    end_time: row.end_time,
    reason: row.reason,
  };
}

/** A planned row: one court on one date, `[start_time, end_time)` in ISO. */
interface PlannedRow {
  venue_id: number;
  block_date: string;
  start_time: string;
  end_time: string;
}

/** Existing blocks the planned rows would overlap (one entry per clashing block). */
function blockConflicts(rows: PlannedRow[], excludeIds: ReadonlySet<string> = new Set()) {
  const found = new Map<string, DbBlock>();
  for (const r of rows) {
    const clash = overlappingBlock(r.venue_id, r.start_time, r.end_time, excludeIds);
    if (clash) found.set(clash.id, clash);
  }
  return [...found.values()].sort((a, b) => ts(a.start_time) - ts(b.start_time)).map(toConflict);
}

/** The API's 409 for the first clash: court, date, time and reason. */
function overlapError(clashes: BlockConflict[]) {
  const first = clashes[0];
  return apiError(
    409,
    'SLOT_UNAVAILABLE',
    `${first.venue_name || 'That court'} is already blocked on ${dayMonthYear(first.block_date)} ` +
      `from ${toIstTimeString(first.start_time)} to ${toIstTimeString(first.end_time)} ("${first.reason}").`,
    { conflicts: clashes.length },
  );
}

/** Future CONFIRMED bookings under the planned rows (what saving them would cancel). */
function bookingsUnder(rows: PlannedRow[]): DbBooking[] {
  const now = nowMs();
  const found = new Map<string, DbBooking>();
  for (const b of db.bookings) {
    if (b.status !== 'CONFIRMED' || ts(b.end_time) <= now) continue;
    if (
      rows.some(
        (r) =>
          r.venue_id === b.venue_id &&
          ts(b.start_time) < ts(r.end_time) &&
          ts(b.end_time) > ts(r.start_time),
      )
    ) {
      found.set(b.id, b);
    }
  }
  return [...found.values()].sort(
    (a, b) => ts(a.start_time) - ts(b.start_time) || a.id.localeCompare(b.id),
  );
}

function toAffected(b: DbBooking): AffectedBooking {
  const user = findUser(b.user_id);
  return {
    booking_id: b.id,
    user_id: b.user_id,
    student_name: user?.full_name ?? 'Student',
    student_short_name: shortName(user?.full_name ?? 'Student'),
    booked_by_staff: isStaffBooking(b),
    venue_id: b.venue_id,
    venue_name: findVenue(b.venue_id)?.name ?? '',
    sport_name: findSport(findVenue(b.venue_id)?.sport_id ?? 0)?.name ?? '',
    start_time: b.start_time,
    end_time: b.end_time,
  };
}

/** The preview fields shared by create and edit; counts stay exact when the list is cut short. */
function toPreview(rows: PlannedRow[], excludeIds: ReadonlySet<string> = new Set()) {
  const bookings = bookingsUnder(rows);
  return {
    block_conflicts: blockConflicts(rows, excludeIds),
    dates: [...new Set(rows.map((r) => r.block_date))].sort(),
    blocks_count: rows.length,
    affected_bookings_count: bookings.length,
    affected_students_count: new Set(bookings.map((b) => b.user_id)).size,
    affected_dates: [...new Set(bookings.map((b) => b.booking_date))].sort(),
    bookings: bookings.slice(0, MAX_PREVIEW_BOOKINGS).map(toAffected),
    bookings_truncated: bookings.length > MAX_PREVIEW_BOOKINGS,
  };
}

function plannedRows(plan: BlockPlan): PlannedRow[] {
  return plan.dates.flatMap((date) =>
    plan.venues.map((venue) => ({
      venue_id: venue.id,
      block_date: date,
      start_time: istDateTime(date, plan.start),
      end_time: istDateTime(date, plan.end),
    })),
  );
}

/**
 * The rows a PATCH / DELETE acts on (`_target_rows`): 404 for an unknown id, 400 once the block
 * has ended; `series` = the group's rows that have not ended (a one-off block acts like single).
 */
function targetRows(id: string, scope: string): DbBlock[] | Response {
  const row = db.blocks.find((b) => b.id === id);
  if (!row) return apiError(404, 'NOT_FOUND', "We couldn't find that block.");
  if (ts(row.end_time) <= nowMs()) return invalidBlock('block', ENDED_MESSAGE);
  if (scope !== 'series' || !row.recurrence_group_id) return [row];
  return db.blocks.filter(
    (b) => b.recurrence_group_id === row.recurrence_group_id && ts(b.end_time) > nowMs(),
  );
}

/** `?scope=` once, `single` (default) or `series`. */
function blockScope(request: Request): string | Response {
  const repeated = repeatedParam(request, 'scope');
  if (repeated) return repeated;
  const scope = new URL(request.url).searchParams.get('scope') ?? 'single';
  return scope === 'single' || scope === 'series'
    ? scope
    : validation('scope must be single or series.');
}

function describeBlock(venues: Venue[], dates: string[], plan: BlockPlan) {
  const courts = venues.map(venueLabel).join(', ');
  const time = `${plan.start}–${plan.end}`;
  if (plan.recurrence) {
    const days = [...plan.recurrence.weekdays]
      .sort()
      .map((d) => WEEKDAY_SHORT[d])
      .join(', ');
    return `${courts}, every ${days} ${time} from ${formatDate(dates[0])} until ${formatDate(dates[dates.length - 1])}`;
  }
  return `${courts} on ${dates.map((d) => formatDate(d)).join(', ')}, ${time}`;
}

/* ───────────────────────────── Staff ───────────────────────────── */

function toStaffMember(user: DbUser, viewer?: DbUser): StaffMember {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    role: user.role as StaffRole,
    last_sign_in_at: user.last_sign_in_at,
    created_at: user.created_at,
    pending_first_sign_in: user.last_sign_in_at === null,
    is_self: viewer?.id === user.id,
    is_last_super_admin: isLastSuperAdmin(user),
    upcoming_bookings_count: db.bookings.filter(
      (b) =>
        b.user_id === user.id &&
        b.status === 'CONFIRMED' &&
        Date.parse(b.end_time) > mockNow().getTime(),
    ).length,
  };
}

/** Would `target` leaving the Super admin role leave no signed-in Super admin? */
function isLastSuperAdmin(target: DbUser): boolean {
  if (target.role !== 'super_admin') return false;
  return !db.users.some(
    (u) => u.id !== target.id && u.role === 'super_admin' && u.last_sign_in_at !== null,
  );
}

function onlySuperAdmin() {
  return apiError(
    403,
    'FORBIDDEN_ROLE',
    'Only a Super admin can add, change or remove a Super admin.',
  );
}

function lastSuperAdminError() {
  return apiError(
    409,
    'LAST_SUPER_ADMIN',
    'This would leave no Super admin. Make someone else a Super admin first.',
  );
}

/* ───────────────────────────── Settings ───────────────────────────── */

const SETTING_LABELS: Record<keyof SettingsPatch, string> = {
  opening_time: 'Courts open from',
  closing_time: 'Courts close at',
  slot_duration_mins: 'Each booking lasts',
  block_granularity_mins: 'Block times step',
  max_block_series_days: 'Longest repeating block',
  quota_scope: 'Daily limit counts',
  default_daily_quota: 'Bookings per student per day',
  max_courts_per_day: 'Different courts per day',
  walk_in_cutoff_mins: 'Late booking cutoff',
  enable_self_cancellation: 'Students can cancel',
  self_cancel_cutoff_mins: 'Free cancel until',
  advance_booking_days: 'Days ahead students can book',
  verification_validity_months: 'Approved access renews every',
  expiry_reminder_days: 'Reminder before access ends',
};
const READ_ONLY_SETTINGS = ['id', 'updated_at', 'updated_by', 'updated_by_name'];

/**
 * Whole-number limits, as `INT_RULES` in backend/app/services/settings_rules.py (G24/H24: the
 * proposed ranges are kept as typo guards). `choices` lists the only allowed values.
 */
const INT_RULES: Partial<
  Record<
    keyof Settings,
    {
      low: number;
      high: number;
      step?: number;
      choices?: number[];
      nullable?: boolean;
      message: string;
    }
  >
> = {
  slot_duration_mins: {
    low: 15,
    high: 240,
    step: 5,
    message: 'A booking must last 15 to 240 minutes, in steps of 5.',
  },
  block_granularity_mins: {
    low: 5,
    high: 60,
    choices: [5, 10, 15, 20, 30, 60],
    message: 'Block times can step by 5, 10, 15, 20, 30 or 60 minutes.',
  },
  max_block_series_days: {
    low: 1,
    high: 366,
    message: 'A repeating block can last 1 to 366 days.',
  },
  default_daily_quota: { low: 1, high: 20, message: 'Each student can book 1 to 20 times a day.' },
  max_courts_per_day: {
    low: 1,
    high: 20,
    nullable: true,
    message: 'The courts-per-day limit must be 1 to 20, or no limit.',
  },
  walk_in_cutoff_mins: {
    low: 0,
    high: 120,
    message: 'The late booking cutoff must be 0 to 120 minutes.',
  },
  self_cancel_cutoff_mins: {
    low: 0,
    high: 1440,
    message: 'The free cancel cutoff must be 0 to 1440 minutes before the start.',
  },
  advance_booking_days: { low: 0, high: 30, message: 'Students can book 0 to 30 days ahead.' },
  verification_validity_months: {
    low: 1,
    high: 60,
    message: 'Approved access must last 1 to 60 months.',
  },
  expiry_reminder_days: {
    low: 1,
    high: 180,
    message: 'The renewal reminder can go 1 to 180 days before access ends.',
  },
};

function intAllowed(value: unknown, rule: NonNullable<(typeof INT_RULES)[keyof Settings]>) {
  if (value === null) return rule.nullable === true;
  if (!isInt(value)) return false;
  if (rule.choices) return rule.choices.includes(value);
  return value >= rule.low && value <= rule.high && value % (rule.step ?? 1) === 0;
}

/**
 * Every problem with a `PATCH /admin/settings` body, as `details.field_errors` (backend
 * `parse_settings_patch` + `settings_errors`): unknown and read-only keys, wrong values, then the
 * rules between settings on the merged result (skipped when one side did not pass its own rule).
 */
function settingsFieldErrors(
  patch: Record<string, unknown>,
  next: Settings,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const key of Object.keys(patch)) {
    if (READ_ONLY_SETTINGS.includes(key))
      errors[key] = "This is set by the server and can't be changed.";
    else if (!(key in SETTING_LABELS))
      errors[key] = 'This is not a booking rule that can be changed.';
  }
  if (!HHMM.test(String(next.opening_time)) || typeof next.opening_time !== 'string') {
    errors.opening_time = 'Opening time must be a time like 08:00.';
  }
  if (!HHMM.test(String(next.closing_time)) || typeof next.closing_time !== 'string') {
    errors.closing_time = 'Closing time must be a time like 20:00.';
  }
  for (const [key, rule] of Object.entries(INT_RULES)) {
    if (rule && !intAllowed(next[key as keyof Settings], rule)) errors[key] = rule.message;
  }
  if (next.quota_scope !== 'per_sport' && next.quota_scope !== 'per_court') {
    errors.quota_scope = 'The daily limit must count per sport or per court.';
  }
  if (typeof next.enable_self_cancellation !== 'boolean') {
    errors.enable_self_cancellation = 'Cancelling by students must be turned on or off.';
  }
  const usable = (...keys: string[]) => keys.every((k) => !(k in errors));
  let openMinutes: number | null = null;
  if (usable('opening_time', 'closing_time')) {
    openMinutes = hhmmToMinutes(next.closing_time) - hhmmToMinutes(next.opening_time);
    if (openMinutes <= 0) {
      errors.opening_time = errors.closing_time = 'Opening time must be before closing time.';
      openMinutes = null;
    }
  }
  if (
    usable('slot_duration_mins') &&
    openMinutes !== null &&
    next.slot_duration_mins > openMinutes
  ) {
    errors.slot_duration_mins = `A booking can't last longer than the courts are open (${openMinutes} minutes).`;
  }
  if (
    usable('slot_duration_mins', 'walk_in_cutoff_mins') &&
    next.walk_in_cutoff_mins >= next.slot_duration_mins
  ) {
    errors.walk_in_cutoff_mins = `The late booking cutoff must be shorter than a booking (${next.slot_duration_mins} minutes).`;
  }
  return errors;
}

/** Plain warnings about a saved change (backend `_warnings`); never errors. */
function settingsWarnings(before: Settings, after: Settings, changed: string[]): string[] {
  const warnings: string[] = [];
  if (changed.some((k) => ['opening_time', 'closing_time', 'slot_duration_mins'].includes(k))) {
    const keep = keepTimesWarning(
      db.bookings.filter((b) => b.status === 'CONFIRMED' && ts(b.end_time) > nowMs()),
    );
    if (keep) warnings.push(keep);
  }
  const quotaLowered = after.default_daily_quota < before.default_daily_quota;
  const courtsLowered =
    after.max_courts_per_day !== null &&
    (before.max_courts_per_day === null || after.max_courts_per_day < before.max_courts_per_day);
  if (quotaLowered || courtsLowered) {
    warnings.push('Bookings already made stay; the lower limit applies to new ones.');
  }
  return warnings;
}

/* ───────────────────────────── Handlers ───────────────────────────── */

/** `AuditAction` values the API accepts in `action_type` (backend `app/models/enums.py`). */
const AUDIT_ACTIONS = new Set([
  'ID_APPROVED',
  'ID_BULK_APPROVED',
  'ID_REJECTED',
  'VERIFICATION_UPDATED',
  'ACCESS_REVOKED',
  'ID_PHOTOS_DELETED',
  'TERMS_ACCEPTED',
  'BOOKING_NO_SHOW',
  'BOOKING_NO_SHOW_UNDONE',
  'BOOKING_CANCELLED_BY_STAFF',
  'BOOKING_MANUAL_CREATED',
  'BLOCK_CREATED',
  'BLOCK_UPDATED',
  'BLOCK_DELETED',
  'SETTINGS_UPDATED',
  'SPORT_CREATED',
  'SPORT_UPDATED',
  'VENUE_CREATED',
  'VENUE_UPDATED',
  'PROGRAM_CREATED',
  'PROGRAM_UPDATED',
  'STAFF_ADDED',
  'STAFF_ROLE_CHANGED',
  'STAFF_REMOVED',
  'STAFF_BOOTSTRAPPED',
  'SUPER_ADMIN_GRANTED_CLI',
  'EMAIL_RETRIED',
  'PERSONAL_DATA_DELETED',
]);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One Activity log item as the API sends it: the actor's current name and email, the role stored
 * on the row (the role at the time, G32) or else their current role, and a target label. All
 * actor fields are null for a system action.
 */
function auditItem(row: AuditEntry): AuditEntry {
  if (!row.actor_id) {
    return { ...row, actor_name: null, actor_email: null, actor_role: null };
  }
  const actor = findUser(row.actor_id);
  return {
    ...row,
    // The API reads the current profile; the mock keeps a name a test or the seed stored.
    actor_name: row.actor_name ?? actor?.full_name ?? null,
    actor_email: actor?.email ?? row.actor_email ?? null,
    actor_role: row.actor_role ?? actor?.role ?? null,
    target_label: row.target_label ?? `${row.target_type} ${row.target_id}`,
  };
}

/** The Activity log download's columns (app/services/activity_export.py). */
const AUDIT_CSV_HEADER = [
  'When (IST)',
  'Who',
  'Role',
  'What happened',
  'Action',
  'Target type',
  'Target id',
  'Details',
] as const;

/** One download row as the API writes it: IST minute, the page's "Who" and role words, guarded text. */
function auditCsvRow(row: AuditEntry): string[] {
  const who = !row.actor_id
    ? 'System (automatic)'
    : row.actor_name?.trim() || row.actor_email?.trim() || 'Someone no longer on file';
  const role =
    row.actor_role === 'student'
      ? 'Student'
      : row.actor_role && isStaffRole(row.actor_role)
        ? ROLE_LABEL[row.actor_role]
        : '';
  const details = row.details && Object.keys(row.details).length ? JSON.stringify(row.details) : '';
  return [
    `${toIstDateString(row.created_at)} ${toIstTimeString(row.created_at)}`,
    guardCell(who),
    role,
    guardCell(row.summary),
    guardCell(row.action_type),
    guardCell(row.target_type),
    guardCell(row.target_id),
    details,
  ];
}

export const staffAdminHandlers = [
  /* ── Booking rules (owner: settings page · AD08) ─────────────────────────────────────── */
  /** [SA] Read the booking rules. */
  http.get(api('/admin/settings'), () => {
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    return HttpResponse.json(db.settings);
  }),

  /**
   * [SA] Live-update the rules: 400 INVALID_SETTINGS with every problem in `details.field_errors`
   * (unknown and read-only keys too), plain warnings about a saved change.
   */
  http.patch(api('/admin/settings'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const patch = await readJson<unknown>(request);
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      return validation('Send a JSON object.');
    }
    // `based_on_updated_at` is not a setting: the `updated_at` the page was opened on (backend
    // `settings_rules.parse_based_on`). Optional; `null` counts as not sent.
    const { based_on_updated_at: rawBase, ...body } = patch as Record<string, unknown>;
    const base =
      rawBase === undefined || rawBase === null
        ? null
        : typeof rawBase === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(rawBase)
          ? Date.parse(rawBase)
          : Number.NaN;
    const changes = Object.fromEntries(
      Object.entries(body).filter(([key]) => key in SETTING_LABELS),
    ) as SettingsPatch;
    const next: Settings = { ...db.settings, ...changes };
    const fieldErrors = settingsFieldErrors(body, next);
    if (base !== null && Number.isNaN(base)) {
      fieldErrors.based_on_updated_at = 'Reload the page and try again.';
    }
    // Someone saved since the page was opened, and this would change something: 409, nothing
    // written (backend `update_settings`). The same values are still the 200 no-op.
    const wouldChange =
      Object.keys(fieldErrors).length > 0 ||
      (Object.keys(changes) as (keyof SettingsPatch)[]).some(
        (key) => JSON.stringify(db.settings[key]) !== JSON.stringify(next[key]),
      );
    if (
      base !== null &&
      !Number.isNaN(base) &&
      base !== Date.parse(db.settings.updated_at) &&
      wouldChange
    ) {
      return apiError(
        409,
        'SETTINGS_CHANGED',
        'Someone else changed the booking rules since you opened this page. Reload to see their changes; yours stay on the page.',
        { updated_by_name: db.settings.updated_by_name, updated_at: db.settings.updated_at },
      );
    }
    if (Object.keys(fieldErrors).length > 0) {
      return apiError(400, 'INVALID_SETTINGS', [...new Set(Object.values(fieldErrors))].join(' '), {
        field_errors: fieldErrors,
      });
    }

    const changedKeys = (Object.keys(changes) as (keyof SettingsPatch)[]).filter(
      (key) => JSON.stringify(db.settings[key]) !== JSON.stringify(next[key]),
    );
    if (changedKeys.length === 0) return HttpResponse.json({ settings: db.settings, warnings: [] });
    const warnings = settingsWarnings(db.settings, next, changedKeys);

    const before: Record<string, unknown> = Object.fromEntries(
      changedKeys.map((k) => [k, db.settings[k]]),
    );
    const after: Record<string, unknown> = Object.fromEntries(changedKeys.map((k) => [k, next[k]]));
    // A schedule change (opening or closing time) keeps both times before and after, and when it
    // took effect, so historical utilisation can rebuild each day's windows (database.md).
    const scheduleKeys = ['opening_time', 'closing_time'] as const;
    const scheduleChanged = changedKeys.some((k) =>
      (scheduleKeys as readonly string[]).includes(k),
    );
    if (scheduleChanged) {
      for (const k of scheduleKeys) {
        before[k] = db.settings[k];
        after[k] = next[k];
      }
    }
    db.settings = { ...next, updated_by_name: user.full_name, updated_at: mockNow().toISOString() };
    audit(
      user,
      'SETTINGS_UPDATED',
      'system_settings',
      1,
      `${nameOf(user)} changed ${plural(changedKeys.length, 'booking rule')}: ${changedKeys
        .map((k) => SETTING_LABELS[k] ?? k)
        .join(', ')}.`,
      { before, after, ...(scheduleChanged ? { effective_at: mockNow().toISOString() } : {}) },
    );
    return HttpResponse.json({ settings: db.settings, warnings });
  }),

  /* ── Rules & regulations (owner: rules page; api-design.md, R3 #89) ──────────────────── */
  /** [SA] The version students accept now, with who published it. */
  http.get(api('/admin/terms'), () => {
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    return HttpResponse.json(adminMockTerms(), { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [SA] Publish the full list as a new version: 201; the same rules as now are a 200 no-op. */
  http.post(api('/admin/terms'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const input = await readJson<Record<string, unknown>>(request);
    const bad = strictBody(input, ['rules', 'based_on_version']) ?? termsRulesProblem(input.rules);
    if (bad) return bad;
    const basedOn = input.based_on_version;
    if (typeof basedOn !== 'string' || basedOn.length < 1 || basedOn.length > 20) {
      return validation('Send the version the rules were based on.');
    }
    // A locked rule (none today) is never part of the list: a copy is dropped.
    const rules = editableMockRules((input.rules as string[]).map((rule) => cleanName(rule)));
    if (rules.length === 0) return validation(ONLY_LOCKED_RULES_MESSAGE);
    const before = adminMockTerms();
    const beforeRules = currentMockTerms().rules;
    if (JSON.stringify(rules) === JSON.stringify(before.rules)) return HttpResponse.json(before);
    // Someone else published since this editor opened (decided 16 Dec 2026): nothing is replaced.
    if (before.version !== basedOn) {
      return apiError(409, 'TERMS_VERSION_CHANGED', TERMS_VERSION_CHANGED_MESSAGE);
    }
    const next = publishMockTerms(rules, user.full_name, mockNow());
    audit(
      user,
      'TERMS_PUBLISHED',
      'terms',
      next.version,
      `${nameOf(user)} published new rules & regulations (version ${next.version}).`,
      {
        before: { version: before.version, rules: beforeRules },
        after: { version: next.version, rules: currentMockTerms().rules },
      },
    );
    return HttpResponse.json(next, { status: 201 });
  }),

  /* ── Privacy notice (Super admin; 21 Dec 2026) ─────────────────────────────────────────── */
  /** [Anyone] The published notice, or `body: null` (version `built-in`) before the first one. */
  http.get(api('/privacy'), () => {
    const row = db.privacyVersions.at(-1);
    const body = row
      ? { version: row.version, body: row.body, published_at: row.published_at }
      : { version: 'built-in', body: null, published_at: null };
    return HttpResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [SA] The notice as the editor sees it. */
  http.get(api('/admin/privacy'), () => {
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    return HttpResponse.json(adminMockPrivacy(), { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [SA] Publish the whole notice as a new version: 201; the same text is a 200 no-op. */
  http.post(api('/admin/privacy'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const input = await readJson<Record<string, unknown>>(request);
    const bad = strictBody(input, ['body', 'based_on_version']);
    if (bad) return bad;
    const basedOn = input.based_on_version;
    if (typeof basedOn !== 'string' || basedOn.length < 1 || basedOn.length > 20) {
      return validation('Send the version the notice was based on.');
    }
    if (typeof input.body !== 'string')
      return validation('Write the privacy notice as plain text.');
    const body = input.body
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!body) return validation('Write the privacy notice before you publish it.');
    if (body.length > 20_000) {
      return validation('Keep the privacy notice to 20,000 characters or fewer.');
    }
    const before = adminMockPrivacy();
    if (before.body === body) return HttpResponse.json(before);
    if (before.version !== basedOn) {
      return apiError(
        409,
        'PRIVACY_VERSION_CHANGED',
        'Someone else published a new privacy notice since you opened this page. Reload to see it; your changes stay in the editor.',
      );
    }
    const day = toIstDateString(mockNow());
    const taken = new Set(db.privacyVersions.map((row) => row.version));
    let version = day;
    for (let n = 2; taken.has(version); n += 1) version = `${day}.${n}`;
    db.privacyVersions.push({
      version,
      body,
      published_at: mockNow().toISOString(),
      published_by_name: user.full_name,
    });
    audit(
      user,
      'PRIVACY_PUBLISHED',
      'privacy_notice',
      version,
      `${nameOf(user)} published a new privacy notice (version ${version}).`,
      { before: { version: before.version, body: before.body }, after: { version, body } },
    );
    return HttpResponse.json(adminMockPrivacy(), { status: 201 });
  }),

  /* ── Block courts (owner: blocks page · AD04, AM07, AM08, AM09; #232, #235) ─────────── */
  /** [SA, Admin] Blocks ending on or after `from_date` (default today), up to `to_date`. */
  http.get(api('/admin/blocks'), ({ request }) => {
    const user = requireStaff('block_courts');
    if (user instanceof Response) return user;
    const p = new URL(request.url).searchParams;
    const venueId = p.get('venue_id') ? Number(p.get('venue_id')) : null;
    const from = p.get('from_date') ?? mockToday();
    const to = p.get('to_date');
    const rows = db.blocks
      .filter(
        (b) =>
          (venueId === null || b.venue_id === venueId) &&
          ts(b.end_time) >= ts(istDateTime(from, '00:00')) &&
          (!to || b.block_date <= to),
      )
      .sort((a, b) => ts(a.start_time) - ts(b.start_time) || a.venue_id - b.venue_id)
      .slice(0, MAX_BLOCK_ROWS);
    return HttpResponse.json({ items: rows.map(toBlock) });
  }),

  /**
   * [SA, RA] Clash check: validated like a create (a reason too, #235), writes nothing; an
   * overlap with another block is reported (`can_create: false`), never a 409.
   */
  http.post(api('/admin/blocks/preview'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('block_courts');
    if (user instanceof Response) return user;
    const input = await readJson<Record<string, unknown>>(request);
    const bad = blockBodyProblem(input, true);
    if (bad) return bad;
    const plan = planBlocks(input);
    if (plan instanceof Response) return plan;
    const preview = toPreview(plannedRows(plan));
    return HttpResponse.json({
      ...preview,
      can_create: preview.block_conflicts.length === 0,
    } satisfies BlockPreview);
  }),

  /**
   * [SA, RA] Create blocks: cancels every overlapping spot (one email per student, the block's
   * reason); an overlap with another block on the same court is 409 SLOT_UNAVAILABLE. Only a
   * repeating block gets a `recurrence_group_id`.
   */
  http.post(api('/admin/blocks'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('block_courts');
    if (user instanceof Response) return user;
    const input = await readJson<Record<string, unknown>>(request);
    const bad = blockBodyProblem(input, true);
    if (bad) return bad;
    const plan = planBlocks(input);
    if (plan instanceof Response) return plan;
    const planned = plannedRows(plan);
    const clashes = blockConflicts(planned);
    if (clashes.length > 0) return overlapError(clashes);

    const groupId = plan.recurrence ? newId('rg') : null;
    // Like the API, each row gets its own insert time (a few microseconds apart in one save).
    const createdAt = mockNow().getTime();
    const rows: DbBlock[] = planned.map((r, index) => ({
      id: newId('blk'),
      venue_id: r.venue_id,
      recurrence_group_id: groupId,
      recurrence: plan.recurrence,
      block_date: r.block_date,
      start_time: r.start_time,
      end_time: r.end_time,
      reason: plan.reason,
      created_by_name: nameOf(user),
      created_at: new Date(createdAt + index).toISOString(),
    }));
    const affected = bookingsUnder(planned);
    const cancelled = cancelByOffice(affected, plan.reason);
    markCancelledBy(affected, rows);
    db.blocks.push(...rows);
    audit(
      user,
      'BLOCK_CREATED',
      groupId ? 'block_series' : 'admin_block',
      groupId ?? rows[0].id,
      `${nameOf(user)} closed ${describeBlock(plan.venues, plan.dates, plan)} for "${plan.reason}" (${plural(cancelled.bookings, 'booking')} cancelled, ${plural(cancelled.students, 'student')} emailed).`,
      {
        after: {
          reason: plan.reason,
          start_time: plan.start,
          end_time: plan.end,
          days: plan.dates.length,
          courts: plan.venues.length,
        },
        cancelled_booking_ids: affected.map((b) => b.id),
      },
    );
    const created: BlockCreated = {
      blocks_created: rows.length,
      recurrence_group_id: groupId,
      block_ids: rows.map((r) => r.id),
      affected_bookings_count: cancelled.bookings,
      affected_students_count: cancelled.students,
      affected_dates: [...new Set(affected.map((b) => b.booking_date))].sort(),
    };
    return HttpResponse.json(created, { status: 201 });
  }),

  /**
   * [SA, RA] Change the times and / or reason of one block or the rest of its series. A field left
   * out keeps each row's own value. `confirm` false (default) = the edit preview; `confirm: true`
   * saves and cancels the spots under the rows it moved (0 rows and no audit when nothing changed).
   */
  http.patch(api('/admin/blocks/:id'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('block_courts');
    if (user instanceof Response) return user;
    const scope = blockScope(request);
    if (scope instanceof Response) return scope;
    const input = await readJson<Record<string, unknown>>(request);
    const bad = blockBodyProblem(input, false);
    if (bad) return bad;
    const rows = targetRows(String(params.id), scope);
    if (rows instanceof Response) return rows;
    const target = rows.find((r) => r.id === params.id)!;

    const start =
      typeof input.start_time === 'string' ? blockTime(input.start_time, 'start_time') : null;
    if (start instanceof Response) return start;
    const end = typeof input.end_time === 'string' ? blockTime(input.end_time, 'end_time') : null;
    if (end instanceof Response) return end;
    if (start !== null && end !== null && hhmmToMinutes(start) >= hhmmToMinutes(end)) {
      return invalidBlock('end_time', 'The block must end after it starts.');
    }
    const reason = typeof input.reason === 'string' ? blockReason(input.reason) : null;
    if (reason instanceof Response) return reason;
    const moved: PlannedRow[] = rows.map((r) => ({
      venue_id: r.venue_id,
      block_date: r.block_date,
      start_time: start !== null ? istDateTime(r.block_date, start) : r.start_time,
      end_time: end !== null ? istDateTime(r.block_date, end) : r.end_time,
    }));
    if (moved.some((m) => ts(m.start_time) >= ts(m.end_time))) {
      return invalidBlock('end_time', 'The block must end after it starts.');
    }
    if (moved.some((m) => ts(m.end_time) <= nowMs())) {
      return invalidBlock('end_time', "A block can't be moved so that it has already ended.");
    }
    const unchanged = rows.every(
      (r, i) =>
        r.start_time === moved[i].start_time &&
        r.end_time === moved[i].end_time &&
        (reason === null || r.reason === reason),
    );
    const ids = new Set(rows.map((r) => r.id));

    if (input.confirm !== true) {
      const preview = toPreview(unchanged ? [] : moved, ids);
      return HttpResponse.json({
        ...preview,
        can_update: preview.block_conflicts.length === 0,
      } satisfies BlockUpdatePreview);
    }
    const nothing: BlockUpdated = {
      blocks_updated: 0,
      recurrence_group_id: target.recurrence_group_id,
      block_ids: rows.map((r) => r.id),
      affected_bookings_count: 0,
      affected_students_count: 0,
      affected_dates: [],
    };
    if (unchanged) return HttpResponse.json(nothing);
    const clashes = blockConflicts(moved, ids);
    if (clashes.length > 0) return overlapError(clashes);

    const before = {
      start_time: toIstTimeString(target.start_time),
      end_time: toIstTimeString(target.end_time),
      reason: target.reason,
    };
    rows.forEach((r, i) => {
      r.start_time = moved[i].start_time;
      r.end_time = moved[i].end_time;
      if (reason !== null) r.reason = reason;
    });
    const affected = bookingsUnder(moved);
    const cancelled = cancelByOffice(affected, reason ?? target.reason);
    markCancelledBy(affected, rows);
    const after = {
      ...(start !== null ? { start_time: start } : {}),
      ...(end !== null ? { end_time: end } : {}),
      ...(reason !== null ? { reason } : {}),
    };
    const venue = findVenue(target.venue_id)!;
    const series = scope === 'series' && target.recurrence_group_id !== null;
    audit(
      user,
      'BLOCK_UPDATED',
      series ? 'block_series' : 'admin_block',
      series ? target.recurrence_group_id! : rows[0].id,
      `${nameOf(user)} changed the block on ${venueLabel(venue)}${rows.length > 1 ? ` (${plural(rows.length, 'day')})` : ` on ${formatDate(target.block_date)}`}${cancelled.bookings ? ` (${plural(cancelled.bookings, 'booking')} cancelled)` : ''}.`,
      {
        before: Object.fromEntries(
          Object.keys(after).map((k) => [k, before[k as keyof typeof before]]),
        ),
        after,
        blocks_updated: rows.length,
        scope,
        cancelled_booking_ids: affected.map((b) => b.id),
      },
    );
    return HttpResponse.json({
      ...nothing,
      blocks_updated: rows.length,
      affected_bookings_count: cancelled.bookings,
      affected_students_count: cancelled.students,
      affected_dates: [...new Set(affected.map((b) => b.booking_date))].sort(),
    } satisfies BlockUpdated);
  }),

  /** [SA, RA] Remove one block or the rest of its series (ended rows stay). Cancelled bookings stay cancelled. */
  http.delete(api('/admin/blocks/:id'), ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('block_courts');
    if (user instanceof Response) return user;
    const scope = blockScope(request);
    if (scope instanceof Response) return scope;
    const rows = targetRows(String(params.id), scope);
    if (rows instanceof Response) return rows;
    const ids = new Set(rows.map((r) => r.id));
    db.blocks = db.blocks.filter((b) => !ids.has(b.id));
    const first = rows[0];
    const venue = findVenue(first.venue_id)!;
    const series = scope === 'series' && first.recurrence_group_id !== null;
    audit(
      user,
      'BLOCK_DELETED',
      series ? 'block_series' : 'admin_block',
      series ? first.recurrence_group_id! : first.id,
      `${nameOf(user)} removed the "${first.reason}" block on ${venueLabel(venue)}${rows.length > 1 ? ` (${plural(rows.length, 'block')})` : ` on ${formatDate(first.block_date)}`}.`,
      {
        before: {
          blocks: rows.map((r) => ({
            id: r.id,
            venue_id: r.venue_id,
            block_date: r.block_date,
            start_time: toIstTimeString(r.start_time),
            end_time: toIstTimeString(r.end_time),
            reason: r.reason,
          })),
        },
        deleted_count: rows.length,
        scope,
      },
    );
    return HttpResponse.json({ deleted_count: rows.length } satisfies BlockDeleted);
  }),

  /* ── Staff & roles (owner: staff page · AD05, AD06) ─────────────────────────────────── */
  http.get(api('/admin/staff'), () => {
    const user = requireStaff('manage_staff');
    if (user instanceof Response) return user;
    const order = (role: string) => STAFF_ROLES.indexOf(role as StaffRole);
    const staff = db.users
      .filter((u) => isStaffRole(u.role))
      .sort(
        (a, b) =>
          order(a.role) - order(b.role) ||
          (a.full_name ?? a.email).localeCompare(b.full_name ?? b.email),
      );
    return HttpResponse.json({ items: staff.map((u) => toStaffMember(u, user)) });
  }),

  /** [SA; Admins add Admins] Add by AU email; role defaults to Admin. 403 DOMAIN_RESTRICTED, 409 ALREADY_STAFF. */
  http.post(api('/admin/staff'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_staff');
    if (user instanceof Response) return user;
    const input = await readJson<Partial<AddStaffInput>>(request);
    const email = input.email?.trim().toLowerCase() ?? '';
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return validation('Enter their email address.');
    if (!email.endsWith(`@${AU_EMAIL_DOMAIN}`)) {
      return apiError(403, 'DOMAIN_RESTRICTED', `Only @${AU_EMAIL_DOMAIN} accounts can be added.`);
    }
    const role = input.role ?? 'admin';
    if (!STAFF_ROLES.includes(role)) return validation('Pick Super admin or Admin.');
    if (role !== 'admin' && user.role !== 'super_admin') return onlySuperAdmin();
    const existing = db.users.find((u) => u.email.toLowerCase() === email);
    if (existing && isStaffRole(existing.role)) {
      return apiError(409, 'ALREADY_STAFF', `${email} is already on the staff list.`);
    }
    let member: DbUser;
    if (existing) {
      existing.role = role;
      member = existing;
    } else {
      member = {
        id: newId('u'),
        email,
        full_name: null,
        role,
        verification_status: 'APPROVED',
        onboarding_complete: true,
        verified_until: null,
        rejection_reason: null,
        rejected_at: null,
        rejected_by_name: null,
        id_card_uploaded_at: null,
        is_resubmission: false,
        approved_by_name: null,
        approved_at: null,
        created_at: mockNow().toISOString(),
        last_sign_in_at: null,
        terms_accepted_at: null,
        terms_version: null,
        privacy_accepted_at: null,
        privacy_version: null,
      };
      db.users.push(member);
    }
    audit(
      user,
      'STAFF_ADDED',
      'staff',
      member.id,
      `${nameOf(user)} added ${email} as ${ROLE_LABEL[role]}.`,
      {
        after: { role },
      },
    );
    return HttpResponse.json(toStaffMember(member, user), { status: 201 });
  }),

  /** [SA; Admin for Admins] Change role. 409 LAST_SUPER_ADMIN if no signed-in Super admin would remain. */
  http.patch(api('/admin/staff/:id'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_staff');
    if (user instanceof Response) return user;
    const target = findUser(String(params.id));
    if (!target || !isStaffRole(target.role)) {
      return apiError(404, 'NOT_FOUND', "We couldn't find that staff member.");
    }
    const input = await readJson<Partial<UpdateStaffInput>>(request);
    if (!input.role || !STAFF_ROLES.includes(input.role))
      return validation('Pick Super admin or Admin.');
    // An Admin manages Admins only: no Super admin can be made, changed or removed by one.
    if (user.role !== 'super_admin' && (target.role !== 'admin' || input.role !== 'admin')) {
      return onlySuperAdmin();
    }
    const before = target.role;
    if (before === input.role) return HttpResponse.json(toStaffMember(target, user));
    if (input.role !== 'super_admin' && isLastSuperAdmin(target)) return lastSuperAdminError();
    target.role = input.role;
    audit(
      user,
      'STAFF_ROLE_CHANGED',
      'staff',
      target.id,
      `${nameOf(user)} changed ${nameOf(target)} from ${ROLE_LABEL[before]} to ${ROLE_LABEL[input.role]}.`,
      { before: { role: before }, after: { role: input.role } },
    );
    return HttpResponse.json(toStaffMember(target, user));
  }),

  /** [SA; Admins remove Admins] Remove staff access (back to a student account; unused pre-created rows are deleted). */
  http.delete(api('/admin/staff/:id'), ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_staff');
    if (user instanceof Response) return user;
    const target = findUser(String(params.id));
    if (!target || !isStaffRole(target.role)) {
      return apiError(404, 'NOT_FOUND', "We couldn't find that staff member.");
    }
    if (user.role !== 'super_admin' && target.role !== 'admin') return onlySuperAdmin();
    if (isLastSuperAdmin(target)) return lastSuperAdminError();
    const before = target.role;
    if (target.last_sign_in_at === null) {
      db.users = db.users.filter((u) => u.id !== target.id);
    } else {
      target.role = 'student';
      target.verification_status = 'PENDING';
      target.onboarding_complete = false;
    }
    audit(
      user,
      'STAFF_REMOVED',
      'staff',
      target.id,
      `${nameOf(user)} removed ${nameOf(target)} from staff (was ${ROLE_LABEL[before]}).`,
      {
        before: { role: before },
        after: { role: 'student' },
      },
    );
    return new HttpResponse(null, { status: 204 });
  }),

  /* ── Activity log (owner: audit page; real API #71, api-design.md) ─────────────────── */
  http.get(api('/admin/audit-logs'), ({ request }) => {
    const user = requireStaff('view_audit_log');
    if (user instanceof Response) return user;
    const p = new URL(request.url).searchParams;
    // format=csv|xlsx: every matching row, no paging (the xlsx is the CSV with the Excel type and
    // name: enough for the download flow, as in the History mock).
    const format = p.get('format') ?? 'json';
    if (!['json', 'csv', 'xlsx'].includes(format)) {
      return validation('Some details are not valid.');
    }
    const actor = p.get('actor_id');
    // Repeated action_type = any of them (G33; the API on main still reads one value).
    const actions = p.getAll('action_type').filter(Boolean);
    const from = p.get('from_date');
    const to = p.get('to_date');
    const rawQ = p.get('q');
    const q = rawQ?.trim().toLowerCase() ?? '';
    const page = Number(p.get('page') ?? 1);
    const pageSize = Number(p.get('page_size') ?? 25);
    // Like the API: anything malformed is a 422, never a silent "no filter".
    if (
      actions.some((a) => !AUDIT_ACTIONS.has(a)) ||
      (from !== null && !ISO_DAY.test(from)) ||
      (to !== null && !ISO_DAY.test(to)) ||
      (from && to && from > to) ||
      (rawQ !== null && (q.length < 2 || q.length > 100)) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100_000 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return validation('Some details are not valid.');
    }
    const rows = db.audit
      .map(auditItem)
      .filter((row) => {
        const date = toIstDateString(row.created_at);
        const text = `${row.actor_name ?? ''} ${row.actor_email ?? ''} ${row.target_label ?? ''}`;
        return (
          (!actor || row.actor_id === actor) &&
          (actions.length === 0 || actions.includes(row.action_type)) &&
          (!from || date >= from) &&
          (!to || date <= to) &&
          (!q || text.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => ts(b.created_at) - ts(a.created_at));
    if (format !== 'json') {
      return new HttpResponse(csvFile(AUDIT_CSV_HEADER, rows.map(auditCsvRow)), {
        headers: {
          'Content-Type':
            format === 'csv'
              ? 'text/csv; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${exportFilename('activity', from, to, format)}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return HttpResponse.json(paginate(rows, page, pageSize), {
      headers: { 'Cache-Control': 'no-store' },
    });
  }),
];
