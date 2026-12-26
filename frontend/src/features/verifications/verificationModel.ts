import type { AdminStudent, RejectionCode, UserListParams } from '@/lib/api/types';
import { withoutDirectionControls } from '@/lib/names';
import { addMonths, formatDate, formatTime, minutesBetween, toIstDateString } from '@/lib/time';

/** "Expiring soon" window. TODO(contract): could default to the expiry_reminder_days setting. */
export const EXPIRING_SOON_DAYS = 30;

export type FilterId = 'waiting' | 'approved' | 'rejected' | 'expired' | 'expiring';

export const FILTERS: ReadonlyArray<{ id: FilterId; label: string; params: UserListParams }> = [
  { id: 'waiting', label: 'Waiting', params: { status: 'PENDING' } },
  { id: 'approved', label: 'Approved', params: { status: 'APPROVED' } },
  { id: 'rejected', label: 'Rejected', params: { status: 'REVOKED' } },
  { id: 'expired', label: 'Expired', params: { status: 'EXPIRED' } },
  {
    id: 'expiring',
    label: 'Expiring soon',
    params: { status: 'APPROVED', expiring_within_days: EXPIRING_SOON_DAYS },
  },
];

/** Students per page of the list (the API default; at most 100). */
export const PAGE_SIZE = 25;

/** The API refuses a shorter search with `422`, so shorter text searches nothing yet. */
export const MIN_SEARCH_LENGTH = 2;
/** The API refuses a longer search with `422` (backend `services/admin_users.py`). */
export const SEARCH_MAX_LENGTH = 100;
/** The search is sent once typing pauses this long (issue #88). */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * Characters as the API counts them (Python `len`: code points), so "🏸" is 1, not the 2 UTF-16
 * units of `String.length` (raters, 22 Dec 2026: an emoji search was sent, refused with `422` and
 * read as "No students match").
 */
export function searchLength(q: string): number {
  return [...q].length;
}

/** The trimmed search text the API gets (at most 100 characters), or '' while it is too short. */
export function searchTerm(q: string): string {
  const chars = [...q.trim()];
  if (chars.length < MIN_SEARCH_LENGTH) return '';
  return chars.slice(0, SEARCH_MAX_LENGTH).join('');
}

export function paramsFor(filter: FilterId, q: string, page = 1): UserListParams {
  const base = FILTERS.find((f) => f.id === filter)!.params;
  const query = searchTerm(q);
  return { ...base, ...(query ? { q: query } : {}), page, page_size: PAGE_SIZE };
}

/**
 * `reason` the server accepts (backend `REASON_MIN_LENGTH` / `REASON_MAX_LENGTH`): at least 5
 * characters the student can see (`visibleLength`) and at most 300 in all, after `cleanReason`.
 */
export const REASON_MIN_LENGTH = 5;
export const REASON_MAX_LENGTH = 300;

/** The reject message exactly as the API stores it, and how much of it a student can see. */
export { cleanReason, visibleLength } from '@/lib/text';

/**
 * The one-tap quick reasons of the reject sheet (AM05; open item 22, product owner, 19 Dec 2026).
 * A tap fills the message box with `message` (still editable) and picks `code` as the
 * `reason_code`. The three with their own code mirror `DEFAULT_REJECTION_MESSAGES` in
 * backend/app/services/verification.py word for word (a test compares them); "ID card has
 * expired" has no code of its own and is sent as `OTHER`. A message typed without a tap is `OTHER`
 * too. Whatever is in the box is sent as `reason`, so the stored and emailed text is what the
 * approver saw.
 */
export interface QuickReason {
  id: string;
  code: RejectionCode;
  label: string;
  /** The text when the student may send new photos (the server default for `code`). */
  message: string;
  /**
   * The text when "Let them send new photos" is unticked: the email then says they can't send new
   * photos in the app, so the reason sends them to the sports office instead (raters, 22 Dec 2026).
   */
  officeMessage: string;
}

export const QUICK_REASONS: ReadonlyArray<QuickReason> = [
  {
    id: 'blurry',
    code: 'PHOTO_UNCLEAR',
    label: 'Photo is blurry or too dark',
    message: 'Your photo is blurry or too dark. Please retake it in good light.',
    officeMessage:
      'Your photo is blurry or too dark. Please bring your University ID card to the sports office.',
  },
  {
    id: 'not-au-id',
    code: 'NOT_AU_ID',
    label: 'Not an Ahmedabad University ID card',
    message:
      "This doesn't look like an Ahmedabad University ID card. Please send photos of the front and back of your University ID card.",
    officeMessage:
      "This doesn't look like an Ahmedabad University ID card. Please bring your University ID card to the sports office.",
  },
  {
    id: 'name',
    code: 'NAME_MISMATCH',
    label: "Name doesn't match",
    message:
      "The name on the ID card doesn't match your Ahmedabad University account. Please send photos of your own University ID card.",
    officeMessage:
      "The name on the ID card doesn't match your Ahmedabad University account. Please bring your own University ID card to the sports office.",
  },
  {
    id: 'expired',
    code: 'OTHER',
    label: 'ID card has expired',
    message:
      'Your ID card has expired. Please send photos of your current Ahmedabad University ID card.',
    officeMessage:
      'Your ID card has expired. Please bring your current Ahmedabad University ID card to the sports office.',
  },
];

/** The quick reason's sentence for the current "Let them send new photos" choice. */
export function reasonMessage(reason: QuickReason, allowReupload: boolean): string {
  return allowReupload ? reason.message : reason.officeMessage;
}

/**
 * A one-off end date (approve, change or extend) must be from today to this many months ahead
 * (#88, decided 13 Dec 2026; the backend's `MAX_VERIFIED_UNTIL_MONTHS`, the largest renewal
 * period Booking rules allow). The server refuses anything else with `VERIFICATION_EXPIRY_REQUIRED`.
 */
export const MAX_VERIFIED_UNTIL_MONTHS = 60;
/** The server's sentence for a date out of that range (error-handling.md). */
export const EXPIRY_OUT_OF_RANGE_MESSAGE = 'Pick an expiry date from today to 5 years ahead.';

/** The last day a one-off end date may be, from the server's today (month-end clamp, like the API). */
export function latestVerifiedUntil(today: string | undefined): string | undefined {
  return today ? addMonths(today, MAX_VERIFIED_UNTIL_MONTHS) : undefined;
}

/** True when `date` (YYYY-MM-DD) is outside today .. today + 60 months; unknown today = in range. */
export function verifiedUntilOutOfRange(date: string, today: string | undefined): boolean {
  if (!today) return false;
  return date < today || date > addMonths(today, MAX_VERIFIED_UNTIL_MONTHS);
}

/** Shown when an approve/reject loses to another approver (`409`) or the student left the queue. */
export const SOMEONE_ELSE_MESSAGE = 'Someone else already checked this student.';

/**
 * `409 ID_PHOTOS_CHANGED` because a staff member deleted the photos (not because the student sent
 * new ones): there is nothing left to approve (raters, 22 Dec 2026).
 */
/** Why Approve and Reject wait, or why only Reject works (see ReviewPanel). */
export const PHOTOS_LOADING_TEXT = 'Wait for both photos to load.';
export const PHOTOS_FAILED_TEXT =
  "A photo couldn't load. Try again before approving. You can still reject.";

/** The open student is not on ID checks any more, and why is not known. */
export const NOT_LISTED_MESSAGE =
  "This student is no longer on ID checks, so there's nothing to decide.";

export const PHOTOS_DELETED_MESSAGE =
  "This student's photos were deleted, so there's nothing to approve. They'll need to send new ones.";

/**
 * The A shortcut waits this long before it approves, with "Undo" on the toast: a stray key or a
 * speech-input word must not approve an ID at once (WCAG 2.1.4; raters, 22 Dec 2026). The Approve
 * button itself approves straight away. Tests set `ms` to 0 (no wait) or shorten it.
 */
export const shortcutUndo = { ms: 5000 };

/** The name to show: `full_name` can be null (or blank), so fall back to the AU email. */
export function studentName(student: Pick<AdminStudent, 'full_name' | 'email'>): string {
  return withoutDirectionControls(student.full_name ?? '').trim() || student.email;
}

export { firstName } from '@/lib/names';

/** "5 h", "40 min", "2 d" — compact waiting time for the queue. */
export function waitedShort(fromIso: string, nowMs: number): string {
  const minutes = Math.max(0, minutesBetween(fromIso, nowMs));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** "5 hours", "40 minutes", "2 days". */
export function waitedLong(fromIso: string, nowMs: number): string {
  const minutes = Math.max(0, minutesBetween(fromIso, nowMs));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  return `${Math.floor(hours / 24)} days`;
}

/** "sent today 10:42 AM" / "sent Thu, 10 Dec 4:00 PM". */
export function sentLine(iso: string | null, nowMs: number | null): string {
  if (!iso) return 'photos not sent';
  const day =
    nowMs !== null && toIstDateString(iso) === toIstDateString(nowMs) ? 'today' : formatDate(iso);
  return `sent ${day} ${formatTime(iso)}`;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where the suggested end date comes from, in words: "6 months from today" (approval date +
 * `verification_validity_months`, ADR-012). Counted from the dates so it follows Booking rules,
 * and only said when `until` is exactly that many months on (with the API's end-of-month clamp);
 * otherwise — server date not loaded yet, a proposal from before IST midnight, a date that is not
 * a real one — the general "the usual renewal".
 */
export function renewalLabel(until: string, today: string | undefined): string {
  if (!today || !ISO_DATE.test(today) || !ISO_DATE.test(until)) return 'the usual renewal';
  const months =
    (Number(until.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
    (Number(until.slice(5, 7)) - Number(today.slice(5, 7)));
  if (months < 1 || addMonths(today, months) !== until) return 'the usual renewal';
  return `${months} ${months === 1 ? 'month' : 'months'} from today`;
}
