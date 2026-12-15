import { ROLE_META } from '@/auth/roles';
import { dayLabel } from '@/features/history/dates';
import type { AuditEntry, Role } from '@/lib/api/types';
import { isStaffRole } from '@/lib/api/types';
import { isDeletedUserEmail, withoutDeletedUserEmails } from '@/lib/deletedUser';
import { formatDate, formatDayHeading, formatTime, toIstDateString } from '@/lib/time';
import { templateLabel } from './emailCopy';

/**
 * Plain words for Activity log rows (R4: no raw codes, no JSON). `action_type` values are the
 * backend's `AuditAction` (`app/models/enums.py`); an action this version doesn't know still lists,
 * as tidied-up words.
 */
export const ACTION_LABELS: Record<string, string> = {
  ID_APPROVED: 'ID approved',
  ID_BULK_APPROVED: 'IDs approved together',
  ID_REJECTED: 'ID rejected',
  ACCESS_REVOKED: 'Access stopped',
  VERIFICATION_UPDATED: 'Access or details changed',
  ID_PHOTOS_DELETED: 'ID photos deleted',
  TERMS_ACCEPTED: 'Terms accepted',
  BOOKING_MANUAL_CREATED: 'Booking added by staff',
  BOOKING_CANCELLED_BY_STAFF: 'Booking cancelled by staff',
  BOOKING_NO_SHOW: 'Marked a no-show',
  BOOKING_NO_SHOW_UNDONE: 'No-show undone',
  BLOCK_CREATED: 'Block added',
  BLOCK_UPDATED: 'Block changed',
  BLOCK_DELETED: 'Block removed',
  SPORT_CREATED: 'Sport added',
  SPORT_UPDATED: 'Sport changed',
  VENUE_CREATED: 'Court added',
  VENUE_UPDATED: 'Court changed',
  PROGRAM_CREATED: 'Programme added',
  PROGRAM_UPDATED: 'Programme changed',
  SETTINGS_UPDATED: 'Booking rules changed',
  TERMS_PUBLISHED: 'Rules & regulations published',
  STAFF_ADDED: 'Staff member added',
  STAFF_ROLE_CHANGED: 'Role changed',
  STAFF_REMOVED: 'Staff member removed',
  STAFF_BOOTSTRAPPED: 'Super admin set up at first sign-in',
  SUPER_ADMIN_GRANTED_CLI: 'Super admin added from the command line',
  EMAIL_RETRIED: 'Email sent again',
  PERSONAL_DATA_DELETED: 'Personal data deleted',
};

/**
 * The "What" filter, grouped the way staff think about the work. `ID_BULK_APPROVED` is left out:
 * nothing writes it any more (a bulk approval is one `ID_APPROVED` row per student).
 */
export const ACTION_GROUPS: ReadonlyArray<{ label: string; actions: readonly string[] }> = [
  {
    label: 'ID checks',
    actions: [
      'ID_APPROVED',
      'ID_REJECTED',
      'ACCESS_REVOKED',
      'VERIFICATION_UPDATED',
      'ID_PHOTOS_DELETED',
      'TERMS_ACCEPTED',
    ],
  },
  {
    label: 'Bookings',
    actions: [
      'BOOKING_MANUAL_CREATED',
      'BOOKING_CANCELLED_BY_STAFF',
      'BOOKING_NO_SHOW',
      'BOOKING_NO_SHOW_UNDONE',
    ],
  },
  { label: 'Blocks', actions: ['BLOCK_CREATED', 'BLOCK_UPDATED', 'BLOCK_DELETED'] },
  {
    label: 'Courts and sports',
    actions: ['SPORT_CREATED', 'SPORT_UPDATED', 'VENUE_CREATED', 'VENUE_UPDATED'],
  },
  { label: 'Programmes', actions: ['PROGRAM_CREATED', 'PROGRAM_UPDATED'] },
  { label: 'Booking rules', actions: ['SETTINGS_UPDATED'] },
  { label: 'Rules & regulations', actions: ['TERMS_PUBLISHED'] },
  {
    label: 'Staff and roles',
    actions: [
      'STAFF_ADDED',
      'STAFF_ROLE_CHANGED',
      'STAFF_REMOVED',
      'STAFF_BOOTSTRAPPED',
      'SUPER_ADMIN_GRANTED_CLI',
    ],
  },
  { label: 'Emails', actions: ['EMAIL_RETRIED'] },
  // The daily retention job (#151, ADR-011): a system action with counts only.
  { label: 'Personal data', actions: ['PERSONAL_DATA_DELETED'] },
];

/** "Some new thing" for an unknown `SOME_NEW_THING`. */
function tidy(code: string): string {
  const words = code.toLowerCase().replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? tidy(action);
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  capacity: 'Players per time slot',
  is_active: 'Open',
  maintenance_note: 'Staff note',
  role: 'Role',
  status: 'Status',
  attempts: 'Tries',
  reason: 'Reason',
  start_time: 'Starts',
  end_time: 'Ends',
  block_date: 'Day',
  verification_status: 'ID status',
  verified_until: 'Can book until',
  program_id: 'Programme',
  admission_year: 'Enrolment year',
  graduation_year: 'Graduation year',
  photos: 'ID photos',
  terms_version: 'Terms version',
  daily_quota_override: 'Daily limit for this sport',
  slot_duration_override: 'Booking length for this sport',
  opening_time: 'Courts open from',
  closing_time: 'Courts close at',
  slot_duration_mins: 'Each booking lasts',
  block_granularity_mins: 'Block time steps',
  max_block_series_days: 'Longest repeating block',
  quota_scope: 'Daily limit counts',
  default_daily_quota: 'Bookings per student per day',
  max_courts_per_day: 'Different courts per day',
  walk_in_cutoff_mins: 'Late booking cutoff',
  enable_self_cancellation: 'Students can cancel',
  self_cancel_cutoff_mins: 'Free cancel until',
  advance_booking_days: 'Days ahead students can book',
  no_show_after_mins: 'No-show can be marked after',
  id_approver_roles: 'Who approves new students',
  verification_validity_months: 'Approved access lasts',
  expiry_reminder_days: 'Reminder before access ends',
  weekdays: 'Days',
  template: 'Email',
};

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? tidy(key);
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const ROLE_WORDS: Record<Role, string> = {
  student: 'Student',
  super_admin: ROLE_META.super_admin.label,
  reception_admin: ROLE_META.reception_admin.label,
  view_only: ROLE_META.view_only.label,
};

/** "Super admin", "Student"; `null` for anything that isn't a role. */
export function roleWords(role: unknown): string | null {
  return typeof role === 'string' && role in ROLE_WORDS ? ROLE_WORDS[role as Role] : null;
}

const STATUS_WORDS: Record<string, string> = {
  APPROVED: 'Approved',
  PENDING: 'Waiting for a check',
  REVOKED: 'Rejected or stopped',
  EXPIRED: 'Expired',
  CONFIRMED: 'Booked',
  NO_SHOW: 'No-show',
  CANCELLED_BY_USER: 'Cancelled by student',
  CANCELLED_BY_ADMIN: 'Cancelled by office',
  FAILED: "Couldn't be sent",
  SENT: 'Sent',
};

const REASON_CODE_WORDS: Record<string, string> = {
  PHOTO_UNCLEAR: 'Photo blurry or dark',
  NOT_AU_ID: 'Not an AU ID card',
  NAME_MISMATCH: "Name doesn't match",
  PROGRAM_YEAR_MISMATCH: "Programme or year doesn't match",
  OTHER: 'Other reason',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)(:\d{2})?$/;

/** "Thu 31 Dec 2026" */
function dateWords(value: string): string {
  return `${formatDate(value)} ${value.slice(0, 4)}`;
}

/** "Fri 11 Dec 2026, 2:20 PM" (IST) */
function dateTimeWords(value: string): string {
  return `${formatDate(value)} ${toIstDateString(value).slice(0, 4)}, ${formatTime(value)}`;
}

/** "8:00 AM" from "08:00" */
function clockWords(value: string): string {
  const [h, m] = value.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const MAX_DEPTH = 3;

/** A before/after value in words ("4 spots", "Closed", "Reception admin", "Thu 31 Dec 2026"). */
export function valueWords(key: string, value: unknown, depth = 0): string {
  if (value === null || value === undefined || value === '') return 'Not set';
  if (value === '[REDACTED]') return 'hidden';
  if (value === '[TRUNCATED]') return 'too long to show';
  if (key === 'is_active') return value ? 'Open' : 'Closed';
  if (key === 'capacity' && typeof value === 'number') {
    return value === 1 ? 'Whole court' : `${value} spots`;
  }
  if (key === 'quota_scope') return value === 'per_court' ? 'per court' : 'per sport';
  if (key === 'weekdays' && Array.isArray(value)) {
    return value.map((d) => WEEKDAYS[Number(d)] ?? String(d)).join(', ');
  }
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'number') {
    if (key.endsWith('_mins')) return `${value} min`;
    if (key.endsWith('_days')) return `${value} ${value === 1 ? 'day' : 'days'}`;
    if (key.endsWith('_months')) return `${value} ${value === 1 ? 'month' : 'months'}`;
    return String(value);
  }
  if (typeof value === 'string') {
    const role = roleWords(value);
    if (role) return role;
    // Only an email is PENDING under plain `status` (a student's check is `verification_status`).
    if (key === 'status' && value === 'PENDING') return 'Waiting to be sent';
    if (key === 'template') return templateLabel(value);
    if ((key.endsWith('status') || key === 'status') && STATUS_WORDS[value]) {
      return STATUS_WORDS[value];
    }
    if (key === 'reason_code' && REASON_CODE_WORDS[value]) return REASON_CODE_WORDS[value];
    if (ISO_DATE.test(value)) return dateWords(value);
    if (ISO_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))) return dateTimeWords(value);
    if (HH_MM.test(value)) return clockWords(value);
    return withoutDeletedUserEmails(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    if (depth >= MAX_DEPTH) return `${value.length} items`;
    return value
      .map((v) => {
        const role = typeof v === 'string' && isStaffRole(v as never) ? roleWords(v) : null;
        return role ?? valueWords(key, v, depth + 1);
      })
      .join(key.endsWith('roles') ? ' and ' : ', ');
  }
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return 'more details';
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return 'Not set';
    return entries
      .map(([k, v]) => {
        const words = valueWords(k, v, depth + 1);
        return v !== null && typeof v === 'object' && !Array.isArray(v)
          ? `${fieldLabel(k)} (${words})`
          : `${fieldLabel(k)}: ${words}`;
      })
      .join('; ');
  }
  return typeof value === 'bigint' ? value.toString() : 'Not set';
}

/** One line of a row's details. */
export type DetailLine =
  | { kind: 'change'; label: string; before: string; after: string }
  | { kind: 'set'; label: string; value: string }
  | { kind: 'removed'; label: string; value: string }
  | { kind: 'unchanged'; label: string; value: string };

/** "Label: old → new", "Label: value", "Label was value", "Label: value (unchanged)". */
export function lineText(line: DetailLine): string {
  switch (line.kind) {
    case 'change':
      return `${line.label}: ${line.before} → ${line.after}`;
    case 'set':
      return `${line.label}: ${line.value}`;
    case 'removed':
      return `${line.label} was ${line.value}`;
    case 'unchanged':
      return `${line.label}: ${line.value} (unchanged)`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Before → after lines from `details.before` / `details.after` (objects only; anything else is ignored). */
export function changeDetailLines(details: { before?: unknown; after?: unknown }): DetailLine[] {
  const before = isRecord(details.before) ? details.before : {};
  const after = isRecord(details.after) ? details.after : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.map((key): DetailLine => {
    const label = fieldLabel(key);
    if (!(key in before)) return { kind: 'set', label, value: valueWords(key, after[key]) };
    if (!(key in after)) return { kind: 'removed', label, value: valueWords(key, before[key]) };
    const old = valueWords(key, before[key]);
    const now = valueWords(key, after[key]);
    // A schedule change stores both times even when one stayed put (logging.md).
    if (old === now) return { kind: 'unchanged', label, value: now };
    return { kind: 'change', label, before: old, after: now };
  });
}

/** Plain-string form of `changeDetailLines` ("Players per time slot: 2 spots → 4 spots"). */
export function changeLines(details: { before?: unknown; after?: unknown }): string[] {
  return changeDetailLines(details).map(lineText);
}

/** Keys that are shown elsewhere or mean nothing to staff. */
const SKIPPED_KEYS = new Set(['before', 'after', 'target_label', 'batch_id']);

/** Facts stored next to before/after (`details.reason`, `cancelled_booking_ids`, …) in words. */
export function extraDetailLines(details: Record<string, unknown>): DetailLine[] {
  const lines: DetailLine[] = [];
  for (const [key, value] of Object.entries(details)) {
    if (SKIPPED_KEYS.has(key) || value === null || value === undefined || value === '') continue;
    switch (key) {
      case 'reason':
        lines.push({ kind: 'set', label: 'Reason', value: valueWords(key, value) });
        break;
      case 'reason_code':
        lines.push({ kind: 'set', label: 'Reason given', value: valueWords(key, value) });
        break;
      case 'source':
        lines.push({
          kind: 'set',
          label: 'End date',
          value:
            value === 'manual'
              ? 'set by hand'
              : value === 'validity_months'
                ? 'the standard period'
                : valueWords(key, value),
        });
        break;
      case 'bulk':
        if (value === true) {
          lines.push({ kind: 'set', label: 'Approved with others', value: 'Yes' });
        }
        break;
      case 'allow_reupload':
        lines.push({ kind: 'set', label: 'Can send new photos', value: value ? 'Yes' : 'No' });
        break;
      case 'cancelled_booking_ids':
        lines.push({
          kind: 'set',
          label: 'Bookings cancelled',
          value: String(Array.isArray(value) ? value.length : valueWords(key, value)),
        });
        break;
      case 'cancelled_bookings':
      case 'affected_bookings_count':
        lines.push({ kind: 'set', label: 'Bookings cancelled', value: valueWords(key, value) });
        break;
      case 'effective_at':
        lines.push({ kind: 'set', label: 'Takes effect', value: valueWords(key, value) });
        break;
      case 'request_id':
        // The same short reference error screens show ("Reference: 1a2b3c4d"), for support.
        lines.push({
          kind: 'set',
          label: 'Reference',
          value: typeof value === 'string' ? value.slice(0, 8) : valueWords(key, value),
        });
        break;
      default:
        lines.push({ kind: 'set', label: fieldLabel(key), value: valueWords(key, value) });
    }
  }
  // The reference is for support: always last.
  return lines.sort((a, b) => Number(a.label === 'Reference') - Number(b.label === 'Reference'));
}

/** Everything worth showing behind "Show details". */
export function detailLines(details: AuditEntry['details'] | null | undefined): DetailLine[] {
  if (!isRecord(details)) return [];
  return [...changeDetailLines(details), ...extraDetailLines(details)];
}

/** Who did it, in words: a name (or email), "Deleted user", or "System (automatic)". */
export function actorWords(
  row: Pick<AuditEntry, 'actor_id' | 'actor_name' | 'actor_email' | 'actor_role'>,
  currentRoles: ReadonlyMap<string, Role>,
): { name: string; role: string | null; system: boolean } {
  if (!row.actor_id) return { name: 'System (automatic)', role: null, system: true };
  const email = row.actor_email?.trim() ?? '';
  const name =
    row.actor_name?.trim() ||
    (isDeletedUserEmail(email) ? 'Deleted user' : email) ||
    'Someone no longer on file';
  // G32: the role stored on the row (the role at the time) when the API sends it, else the
  // actor's current role.
  const role = roleWords(row.actor_role) ?? roleWords(currentRoles.get(row.actor_id));
  return { name, role, system: false };
}

/** "Today, 1:05 PM", "Thu 10 Dec, 11:45 PM", "Mon 3 Nov 2025, 10:00 AM" (IST; the year when not this year). */
export function auditWhen(iso: string, now: number = Date.now()): string {
  const day = dayLabel(iso, now);
  const year = toIstDateString(iso).slice(0, 4);
  const thisYear = toIstDateString(now).slice(0, 4);
  const withYear = day === formatDate(iso) && year !== thisYear ? `${day} ${year}` : day;
  return `${withYear}, ${formatTime(iso)}`;
}

/** "Monday 3 November 2025, 10:00 AM IST" (hover text). */
export function auditWhenFull(iso: string): string {
  return `${formatDayHeading(iso)} ${toIstDateString(iso).slice(0, 4)}, ${formatTime(iso)} IST`;
}
