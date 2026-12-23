/**
 * Pure helpers for the student booking screens (S05–S10, SD01–SD02): wording, pre-computed
 * times, quota lines, old Invite friends links and self-cancel rules. No React in here.
 * "Now" always comes from the server (`server_time` + elapsed), never the device clock alone.
 */
import { isApiError, type ApiError } from '@/lib/api/client';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import { SELF_CANCEL_GRACE_MINS } from '@/lib/constants';
import type {
  Booking,
  CourtSlots,
  IsoDate,
  PublicSettings,
  Quota,
  Slot,
  SlotGrid,
  SlotState,
} from '@/lib/api/types';
import { addDays, formatDate, formatTime, IST_TIME_ZONE, toIstDateString } from '@/lib/time';

const MINUTE_MS = 60_000;
const ts = (iso: string) => Date.parse(iso);

/* ───────────────────────────── Dates & times ───────────────────────────── */

const longDayFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

/** "Friday 11 December" for a `YYYY-MM-DD` date (IST). */
export function formatLongDay(date: IsoDate): string {
  return longDayFormatter.format(new Date(`${date}T12:00:00+05:30`));
}

/** "Today" / "Tomorrow" / "Yesterday" / "Fri, 11 Dec". */
export function dayLabel(date: IsoDate, today: IsoDate | undefined): string {
  if (today) {
    if (date === today) return 'Today';
    if (date === addDays(today, 1)) return 'Tomorrow';
    if (date === addDays(today, -1)) return 'Yesterday';
  }
  return formatDate(date);
}

/** "today" or "on Sat, 12 Dec" — used inside sentences. */
export function whenPhrase(date: IsoDate | undefined, today: IsoDate | undefined): string {
  return !date || !today || date === today ? 'today' : `on ${formatDate(date)}`;
}

/**
 * "Badminton, Court 1", but "Tennis Court" alone when the court's name already says the sport
 * (raters, 22 Dec 2026: "Tennis, Tennis Court").
 */
export function courtWithSport(sportName: string, courtName: string): string {
  return courtName.toLowerCase().includes(sportName.toLowerCase())
    ? courtName
    : `${sportName}, ${courtName}`;
}

/** "2:00 – 3:00 PM", or "11:00 AM – 12:00 PM" when the halves of the day differ. */
export function formatSlotRange(start: string, end: string): string {
  const from = formatTime(start);
  const to = formatTime(end);
  return from.slice(-2) === to.slice(-2) ? `${from.slice(0, -3)} – ${to}` : `${from} – ${to}`;
}

/* ───────────────────────────── Slots & courts ───────────────────────────── */

export const isBookable = (state: SlotState) => state === 'open' || state === 'last';

/** Stable key for a court + slot start (the start is compared as an instant, not a string). */
export function slotKey(venueId: number, start: string): string {
  return `${venueId}|${ts(start)}`;
}

export function findSlot(
  grid: SlotGrid | undefined,
  venueId: number,
  start: string,
): { court: CourtSlots; slot: Slot } | null {
  const court = grid?.venues.find((c) => c.venue_id === venueId);
  const slot = court?.slots.find((s) => ts(s.start) === ts(start));
  return court && slot ? { court, slot } : null;
}

/* ───────────────────────────── Quota ───────────────────────────── */

export interface QuotaSummary {
  /** Bookings allowed per day for this sport (per_sport) or per court (per_court). */
  limit: number;
  /** Left for this sport (per_sport) or on the court with the most left (per_court). */
  remaining: number;
  scope: Quota['quota_scope'];
  /** Nothing more can be booked for this sport on that day. */
  usedUp: boolean;
}

/** Quota for one sport. For `per_court`, pass the sport's court ids so other sports are ignored. */
export function quotaFor(
  quota: Quota | undefined,
  sportId: number | undefined,
  venueIds: number[] = [],
): QuotaSummary | null {
  if (!quota || sportId === undefined) return null;
  const sport = quota.sports.find((s) => s.sport_id === sportId);
  if (!sport) return null;
  if (quota.quota_scope === 'per_court') {
    const courts = quota.venues.filter((v) => venueIds.includes(v.venue_id));
    const remaining = courts.length ? Math.max(...courts.map((v) => v.remaining)) : sport.limit;
    return { limit: sport.limit, remaining, scope: 'per_court', usedUp: remaining === 0 };
  }
  return {
    limit: sport.limit,
    remaining: sport.remaining,
    scope: 'per_sport',
    usedUp: sport.remaining === 0,
  };
}

/** Remaining bookings for a booking's sport/court on its day, as the server counts them. */
export function remainingFor(
  quota: Quota | undefined,
  booking: Booking,
): { remaining: number; limit: number } | null {
  if (!quota || quota.date !== booking.booking_date) return null;
  if (quota.quota_scope === 'per_court') {
    const venue = quota.venues.find((v) => v.venue_id === booking.venue_id);
    return venue ? { remaining: venue.remaining, limit: venue.limit } : null;
  }
  const sport = quota.sports.find((s) => s.sport_id === booking.sport_id);
  return sport ? { remaining: sport.remaining, limit: sport.limit } : null;
}

/* ───────────────────────────── Confirm sheet lines (S06 / SD02) ───────────────────────────── */

export interface ConfirmLines {
  /** Set when the time has already started (walk-in): go to the court straight away. */
  started: string | null;
  cancel: string;
  quota: string | null;
}

export function confirmLines({
  slot,
  settings,
  serverNow,
  quota,
  when,
}: {
  slot: Slot;
  settings: PublicSettings;
  /** Server-anchored "now" in ms. */
  serverNow: number;
  quota: QuotaSummary | null;
  /** "today" or "on Sat, 12 Dec". */
  when: string;
}): ConfirmLines {
  const start = ts(slot.start);
  const started =
    serverNow >= start ? 'This time has already started, so go to the court straight away.' : null;

  let cancel: string;
  if (!settings.enable_self_cancellation) {
    cancel =
      'Cancelling is turned off by the sports office right now, so only book if you can come.';
  } else if (settings.self_cancel_cutoff_mins === 0 && serverNow < start) {
    cancel = `Changed your mind? Cancel free any time before ${formatTime(start)}.`;
  } else {
    const cancelUntil = start - settings.self_cancel_cutoff_mins * MINUTE_MS;
    cancel =
      serverNow <= cancelUntil
        ? `Changed your mind? Cancel free until ${formatTime(cancelUntil)}.`
        : `Tapped by mistake? You can undo it within ${SELF_CANCEL_GRACE_MINS} minutes.`;
  }

  let quotaText: string | null = null;
  if (quota) {
    const where = quota.scope === 'per_court' ? ' on this court' : '';
    quotaText =
      quota.limit === 1
        ? `This uses your 1 booking${where} ${when}.`
        : `This uses 1 of your ${quota.limit} bookings${where} ${when}.`;
  }

  return {
    started,
    cancel,
    quota: quotaText,
  };
}

/* ───────────────────────────── Self-cancel (Rule 6) ───────────────────────────── */

export interface CancelInfo {
  /** The Cancel button may be shown. */
  canCancel: boolean;
  /** Self-cancellation is switched on in settings. */
  enabled: boolean;
  /**
   * Free cancellation ends (start − cutoff) in ms; null when self-cancel is off. With a cutoff of
   * 0 this equals the start, and cancelling is allowed only strictly before it.
   */
  cancelUntil: number | null;
  /** The cutoff is 0: "any time before the start" (exactly at the start is too late). */
  untilStart: boolean;
  /** End of the 3-minute grace window in ms (created_at + 3 min, capped at end_time). */
  undoUntil: number;
  /** Only the grace window is still open (the normal cutoff has passed). */
  graceOnly: boolean;
}

/**
 * Rule 6: cancel while `now < start` AND `start − now >= cutoff` (cutoff 0 = any time strictly
 * before the start), or within 3 minutes of `created_at` while `now < end_time` (covers walk-in
 * misclicks too). Mirrors the server; the server still has the last word
 * (400 CANCELLATION_WINDOW_CLOSED, e.g. when staff changed the booking first).
 */
export function cancelInfo(
  booking: Booking,
  settings: PublicSettings,
  serverNow: number,
): CancelInfo {
  const start = ts(booking.start_time);
  const end = ts(booking.end_time);
  const enabled = settings.enable_self_cancellation;
  // The server's own window (#52, #53) wins: the cached /me settings go stale when staff change
  // the cutoff mid-day. The settings are only the fallback for responses without it.
  const cancelUntil = !enabled
    ? null
    : booking.cancel_until
      ? ts(booking.cancel_until)
      : start - settings.self_cancel_cutoff_mins * MINUTE_MS;
  const undoUntil = Math.min(
    booking.undo_until
      ? ts(booking.undo_until)
      : ts(booking.created_at) + SELF_CANCEL_GRACE_MINS * MINUTE_MS,
    end,
  );
  const byCutoff = cancelUntil !== null && serverNow < start && serverNow <= cancelUntil;
  const byGrace = serverNow <= undoUntil && serverNow < end;
  const canCancel = enabled && booking.status === 'CONFIRMED' && (byCutoff || byGrace);
  return {
    canCancel,
    enabled,
    cancelUntil,
    untilStart: cancelUntil !== null && cancelUntil === start,
    undoUntil,
    graceOnly: canCancel && !byCutoff,
  };
}

/** Milliseconds of Undo right after booking (server timestamps only, so no clock skew). */
export function undoWindowMs(booking: Booking): number {
  const created = ts(booking.created_at);
  const until = Math.min(
    created + SELF_CANCEL_GRACE_MINS * MINUTE_MS,
    ts(booking.end_time),
    booking.undo_until ? ts(booking.undo_until) : Infinity,
  );
  return Math.max(0, until - created);
}

/**
 * Id of the "Booked. Undo within 3 min" toast for one booking. Cancelling that booking anywhere
 * else (My bookings, the desktop rail) dismisses it, so a stale Undo never says "too late".
 */
/**
 * How long the "Booked. Undo" toast stays on screen (raters, 22 Dec 2026): a few seconds, not the
 * whole 3-minute window. Undo stays on "You're in!", and Cancel on My bookings and the rail.
 */
export const UNDO_TOAST_MS = 10_000;

export function undoToastId(bookingId: string): string {
  return `booking-undo-${bookingId}`;
}

/* ─────────────── Old Invite friends links (/book?sport=&venue=&start=) ─────────────── */

export interface DeepLink {
  sportId: number;
  venueId: number;
  start: string;
  /** IST date of the linked slot. */
  date: IsoDate;
  key: string;
}

/** Sport id from `?sport=` (also kept on its own after a chip is picked). */
export function parseSportParam(params: URLSearchParams): number | undefined {
  return positiveInt(params.get('sport'));
}

/** A plain positive integer ("2"), nothing else ("2.5", "1e2", " 3", "-1" are rejected). */
function positiveInt(raw: string | null): number | undefined {
  if (raw === null || !/^\d{1,9}$/.test(raw)) return undefined;
  const value = Number(raw);
  return value > 0 ? value : undefined;
}

/** ISO 8601 date-time with a UTC offset, e.g. `2026-12-11T17:00:00+05:30`. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * The written calendar day and clock time exist (no 30 February, no 25:00). `Date.parse` rolls
 * such values over to another day instead of refusing them.
 */
function isRealDateTime(value: string): boolean {
  const [y, mo, d, h, mi, s = 0] = value.match(/\d+/g)!.slice(0, 6).map(Number);
  const day = new Date(Date.UTC(y, mo - 1, d));
  return (
    day.getUTCFullYear() === y &&
    day.getUTCMonth() === mo - 1 &&
    day.getUTCDate() === d &&
    h <= 23 &&
    mi <= 59 &&
    s <= 59
  );
}

/** `/book?sport=<id>&venue=<id>&start=<iso>` → DeepLink (null when incomplete or invalid). */
export function parseDeepLink(params: URLSearchParams): DeepLink | null {
  const sportId = parseSportParam(params);
  const venueId = positiveInt(params.get('venue'));
  // A raw "+" in a pasted link arrives as a space: put the offset sign back.
  const start = params
    .get('start')
    ?.trim()
    .replace(/ (\d{2}:?\d{2})$/, '+$1');
  if (sportId === undefined || venueId === undefined) return null;
  if (!start || !ISO_WITH_OFFSET.test(start) || Number.isNaN(ts(start))) return null;
  if (!isRealDateTime(start)) return null;
  return {
    sportId,
    venueId,
    start,
    date: toIstDateString(start),
    key: `${sportId}|${venueId}|${ts(start)}`,
  };
}

/* ───────────────────────────── Notices (banner above the grid) ───────────────────────────── */

export interface Notice {
  id: string;
  /** 'link' = explains an Invite friends link; 'booking' = a booking attempt failed. */
  source: 'link' | 'booking';
  tone: 'info' | 'success' | 'warn' | 'danger';
  title: string;
  text?: string;
  /** Add a "See my bookings" link. */
  myBookingsLink?: boolean;
  /** SLOT_UNAVAILABLE: add the block reason from the refreshed grid when there is one. */
  closedSlot?: { venueId: number; start: string };
}

/** Invite link to a time that is over, on another day, or on a closed court. */
export const LINK_GONE = "That time isn't available any more — here are today's times.";

/**
 * The banner title for each reason an Invite friends link can't be booked (also
 * `INVITE_MISS_COPY` in inviteLink.ts). Plain words; the final copy is still open (item 40).
 */
export const LINK_MISS_TITLES = {
  not_found: LINK_GONE,
  past: LINK_GONE,
  full: 'Someone booked this court',
  mine: 'You booked this court',
  blocked: 'This time is closed now.',
  limit: "You've used your bookings for today",
} as const satisfies Record<'not_found' | Exclude<SlotState, 'open' | 'last'>, string>;

/** "for today" / "on Wed, 23 Dec": the day a used-up limit is about. */
function forWhen(when: string): string {
  return when === 'today' ? 'for today' : when;
}

/**
 * Why a linked slot can't be booked (an Invite friends link opened on a non-bookable slot).
 * `when` is the day on screen ("today" / "on Wed, 23 Dec"): the limit is per day and per sport,
 * so "book again tomorrow" was wrong for a student looking at tomorrow (raters, 22 Dec 2026).
 */
export function linkNotice(
  court: CourtSlots,
  slot: Slot,
  quota: QuotaSummary | null,
  when = 'today',
): Notice | null {
  const at = `${court.name} at ${formatTime(slot.start)}`;
  const base = { id: `link-${slotKey(court.venue_id, slot.start)}`, source: 'link' } as const;
  switch (slot.state) {
    case 'open':
    case 'last':
      return null;
    case 'mine':
      return {
        ...base,
        tone: 'success',
        title: LINK_MISS_TITLES.mine,
        text: `${at} is yours.`,
        myBookingsLink: true,
      };
    case 'full':
      return {
        ...base,
        tone: 'warn',
        title: LINK_MISS_TITLES.full,
        text: `${at} is already booked. Pick another time below.`,
      };
    case 'blocked':
      return {
        ...base,
        tone: 'warn',
        title: LINK_MISS_TITLES.blocked,
        text: `The sports office closed ${at}${slot.block_reason ? ` for “${slot.block_reason}”` : ''}. Pick another time below.`,
      };
    case 'limit':
      return {
        ...base,
        tone: 'warn',
        title: `You've used your bookings ${forWhen(when)}`,
        text:
          quota?.scope === 'per_court'
            ? `So you can't book ${at}. Try another court or another day.`
            : `So you can't book ${at}. Try another sport or another day.`,
      };
    case 'past':
    default:
      return { ...base, tone: 'info', title: LINK_MISS_TITLES.past };
  }
}

let noticeCounter = 0;

/**
 * Booking errors that change what the grid shows (error-handling.md "UI Copy for Errors"): close
 * the sheet, show this banner above the grid and refetch. Anything else (network, server…)
 * returns null and stays inside the sheet so the student can retry.
 */
export function bookingErrorNotice(
  error: unknown,
  court: CourtSlots,
  slot: Slot,
  /** The day on screen: "today" or "on Wed, 23 Dec" (QUOTA_EXCEEDED names it). */
  when = 'today',
): Notice | null {
  if (!isApiError(error)) return null;
  noticeCounter += 1;
  const id = `booking-${error.code}-${noticeCounter}`;
  const time = formatTime(slot.start);
  const base = { id, source: 'booking' } as const;
  switch (error.code) {
    case 'SLOT_FULL':
      return {
        ...base,
        tone: 'warn',
        title: messageForCode('SLOT_FULL'),
        text: `Someone booked ${court.name} at ${time} a moment ago. The times below are up to date — pick another one.`,
      };
    case 'SLOT_UNAVAILABLE':
      return {
        ...base,
        tone: 'warn',
        title: messageForCode('SLOT_UNAVAILABLE'),
        text: closedSentence(court, slot, blockReasonOf(error)),
        closedSlot: { venueId: court.venue_id, start: slot.start },
      };
    case 'ALREADY_BOOKED_THIS_SLOT':
      return {
        ...base,
        tone: 'info',
        title: messageForCode('ALREADY_BOOKED_THIS_SLOT'),
        myBookingsLink: true,
      };
    case 'QUOTA_EXCEEDED':
      return {
        ...base,
        tone: 'warn',
        title:
          when === 'today'
            ? messageForCode('QUOTA_EXCEEDED')
            : `You've used all your bookings ${when}.`,
        text: 'The times now show “Limit reached”. Try another sport or another day.',
      };
    case 'INVALID_WINDOW':
      return {
        ...base,
        tone: 'warn',
        title: messageForCode('INVALID_WINDOW'),
        text: 'Pick a later time below.',
      };
    case 'ACCOUNT_UNVERIFIED':
      return { ...base, tone: 'danger', title: getErrorMessage(error) };
    default:
      return null;
  }
}

/** `details.block_reason` of a `409 SLOT_UNAVAILABLE` from `POST /bookings` (#51), if any. */
function blockReasonOf(error: ApiError): string | null {
  const details = error.details;
  if (details && typeof details === 'object' && 'block_reason' in details) {
    const reason = details.block_reason;
    return typeof reason === 'string' && reason ? reason : null;
  }
  return null;
}

function closedSentence(court: CourtSlots, slot: Slot, reason: string | null): string {
  const at = `${court.name} at ${formatTime(slot.start)}`;
  return reason
    ? `The sports office closed ${at} for “${reason}”. Pick another time below.`
    : `${at} can't be booked any more. Pick another time below.`;
}

/** Prefers the block reason from the refreshed grid (it is the latest word) over the error's. */
export function closedText(notice: Notice, grid: SlotGrid | undefined): string | undefined {
  if (!notice.closedSlot) return notice.text;
  const found = findSlot(grid, notice.closedSlot.venueId, notice.closedSlot.start);
  const reason = found?.slot.block_reason;
  if (!found || !reason) return notice.text;
  return closedSentence(found.court, found.slot, reason);
}

/**
 * Sentence for a failed self-cancel or Undo. `CANCELLATION_WINDOW_CLOSED` gets the short wording
 * students read here; every other code uses the shared copy (error-handling.md).
 */
export function cancelErrorMessage(error: unknown): string {
  if (isApiError(error, 'CANCELLATION_WINDOW_CLOSED')) {
    return "It's too late to cancel this booking yourself.";
  }
  return getErrorMessage(error);
}

/* ───────────────────────────── AU Native: day strip, hours, venue ───────────────────────────── */

const weekdayShortFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  weekday: 'short',
});
const monthLongFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIME_ZONE,
  month: 'long',
});

export interface StripDay {
  date: IsoDate;
  /** "Today", then "Sun", "Mon"… */
  label: string;
  /** Day of the month, "19". */
  dayOfMonth: string;
  /** "December" (screen readers only). */
  month: string;
  /** Inside the booking window (`today … today + advance_booking_days`). */
  open: boolean;
}

/** The 7 days of the AU Native day strip (SPEC §4.3), starting today (IST). */
export function stripDays(today: IsoDate, advanceDays: number, count = 7): StripDay[] {
  return Array.from({ length: count }, (_, index) => {
    const date = addDays(today, index);
    const noon = new Date(`${date}T12:00:00+05:30`);
    return {
      date,
      label: index === 0 ? 'Today' : weekdayShortFormatter.format(noon),
      dayOfMonth: String(Number(date.slice(8, 10))),
      month: monthLongFormatter.format(noon),
      open: index <= Math.max(0, advanceDays),
    };
  });
}

/**
 * Courts still free on a sport's grid: every court-hour that is free, including the ones the
 * student can't take because their daily limit is used (the court itself is still free).
 */
export function courtHoursFree(courts: CourtSlots[]): number {
  return courts.reduce(
    (sum, court) =>
      sum +
      court.slots.filter(
        (slot) => slot.state === 'open' || slot.state === 'last' || slot.state === 'limit',
      ).length,
    0,
  );
}

/**
 * What the sport's courts are called, plural and lower case: "tables" when every name is
 * "Table 1", "Table 2"…, "nets", "grounds"; "courts" otherwise.
 */
export function courtNoun(courts: CourtSlots[], count = courts.length): string {
  const words = new Set(courts.map((court) => court.name.trim().split(/\s+/)[0]?.toLowerCase()));
  const word = words.size === 1 ? [...words][0] : undefined;
  const singular = word && ['court', 'table', 'net', 'ground'].includes(word) ? word : 'court';
  return count === 1 ? singular : `${singular}s`;
}

/** "7:00 PM" → { clock: "7:00", period: "PM" } for the Playfair hour and its small caps. */
export function hourParts(start: string): { clock: string; period: string } {
  const [clock, period = ''] = formatTime(start).split(/\s+/);
  return { clock, period };
}

/**
 * The banner when the poll shows the court in the open sheet was booked by someone else
 * (same words as a `409 SLOT_FULL`): the sheet closes and the student picks again.
 */
export function takenNotice(court: CourtSlots, slot: Slot): Notice {
  noticeCounter += 1;
  return {
    id: `taken-${slotKey(court.venue_id, slot.start)}-${noticeCounter}`,
    source: 'booking',
    tone: 'warn',
    title: messageForCode('SLOT_FULL'),
    text: `Someone booked ${court.name} at ${formatTime(slot.start)} a moment ago. The times below are up to date — pick another one.`,
  };
}

/**
 * `?date=YYYY-MM-DD` on /book (e.g. "Book another time" from My bookings): the day to show, when
 * it is a real date inside the booking window `[today, today + advanceDays]`; otherwise undefined
 * (the page shows today).
 */
export function parseDateParam(
  params: URLSearchParams,
  today: IsoDate,
  advanceDays: number,
): IsoDate | undefined {
  const raw = params.get('date');
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || !isRealDateTime(`${raw}T12:00`)) return undefined;
  if (raw < today || raw > addDays(today, Math.max(0, advanceDays))) return undefined;
  return raw;
}
