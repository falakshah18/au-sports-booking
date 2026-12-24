/**
 * Mock versions of the server's business rules (docs/03-architecture/booking-engine.md + v2
 * brief) and DB-row → DTO mappers. Shared by all handler files.
 */
import { VERIFICATION_EXPIRED } from '@/lib/cancellationReason';
import { SELF_CANCEL_GRACE_MINS } from '@/lib/constants';
import type {
  AdminStudent,
  Booking,
  Me,
  Quota,
  Slot,
  SlotGrid,
  SlotState,
  BookableSport,
  ProposedUntilSource,
  Sport,
  StaffHomeSummary,
  StaffRef,
  VerificationStatus,
} from '@/lib/api/types';
import { isStaffRole } from '@/lib/api/types';
import { rolePermissions } from '@/auth/permissions';
import { initialsOf } from '@/lib/initials';
import {
  addDays,
  addMinutes,
  addMonths,
  hhmmToMinutes,
  istDateTime,
  minutesToHhmm,
  toIstDateString,
  toIstTimeString,
  IST_OFFSET_MINUTES,
} from '@/lib/time';
import { mockNow, mockToday } from './clock';
import {
  db,
  MOCK_BUILT_IN_PRIVACY_VERSION,
  type DbBlock,
  type DbBooking,
  type DbSport,
  type DbUser,
} from './db';
import { currentMockTerms } from './terms';

const ts = (iso: string) => Date.parse(iso);

/* ───────────────────────────── Lookups ───────────────────────────── */

export const findUser = (id: string) => db.users.find((u) => u.id === id);
export const findVenue = (id: number) => db.venues.find((v) => v.id === id);
export const findSport = (id: number) => db.sports.find((s) => s.id === id);

/** `GET /sports` item exactly as #50 sends it: active sports with active `{ id, name, capacity }` courts. */
export function bookableSport(sport: DbSport): BookableSport {
  return {
    id: sport.id,
    name: sport.name,
    daily_quota_override: sport.daily_quota_override,
    slot_duration_override: sport.slot_duration_override,
    venues: db.venues
      .filter((v) => v.sport_id === sport.id && v.is_active)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((v) => ({ id: v.id, name: v.name, capacity: v.capacity })),
  };
}

export function sportWithVenues(sport: DbSport, includeInactive = false): Sport {
  return {
    ...sport,
    venues: db.venues.filter((v) => v.sport_id === sport.id && (includeInactive || v.is_active)),
  };
}

/* ───────────────────────────── Slot generation ───────────────────────────── */

export function effectiveSlotMins(sport: DbSport): number {
  return sport.slot_duration_override ?? db.settings.slot_duration_mins;
}

export function effectiveQuota(sport: DbSport): number {
  return sport.daily_quota_override ?? db.settings.default_daily_quota;
}

/** Deterministic windows [start, end) for a date, incl. a shorter final slot if long enough. */
export function slotWindows(date: string, sport: DbSport): Array<{ start: string; end: string }> {
  const { opening_time, closing_time, walk_in_cutoff_mins } = db.settings;
  const duration = effectiveSlotMins(sport);
  const open = hhmmToMinutes(opening_time);
  const close = hhmmToMinutes(closing_time);
  const windows: Array<{ start: string; end: string }> = [];
  let cursor = open;
  while (cursor + duration <= close) {
    windows.push({
      start: istDateTime(date, minutesToHhmm(cursor)),
      end: istDateTime(date, minutesToHhmm(cursor + duration)),
    });
    cursor += duration;
  }
  if (close - cursor >= walk_in_cutoff_mins && close > cursor) {
    windows.push({
      start: istDateTime(date, minutesToHhmm(cursor)),
      end: istDateTime(date, minutesToHhmm(close)),
    });
  }
  return windows;
}

/** CONFIRMED bookings occupying a venue slot (cancellations free the court). */
export function confirmedInSlot(venueId: number, start: string): DbBooking[] {
  const t = ts(start);
  return db.bookings.filter(
    (b) => b.venue_id === venueId && b.status === 'CONFIRMED' && ts(b.start_time) === t,
  );
}

/** First admin block overlapping [start, end) on the venue. (Mock: the whole slot is closed.) */
export function blockFor(venueId: number, start: string, end: string): DbBlock | undefined {
  const s = ts(start);
  const e = ts(end);
  return db.blocks.find(
    (b) => b.venue_id === venueId && ts(b.start_time) < e && ts(b.end_time) > s,
  );
}

/* ───────────────────────────── Quota ───────────────────────────── */

/** Bookings that count toward quota: CONFIRMED only (business rule 2). */
function countingBookings(userId: string, date: string): DbBooking[] {
  return db.bookings.filter(
    (b) => b.user_id === userId && b.booking_date === date && b.status === 'CONFIRMED',
  );
}

export function buildQuota(user: DbUser, date: string): Quota {
  // The same per-person quota for everyone who books, staff included (ADR-017).
  const mine = countingBookings(user.id, date);
  const sports = db.sports
    .filter((s) => s.is_active)
    .map((sport) => {
      const limit = effectiveQuota(sport);
      const used = mine.filter((b) => b.sport_id === sport.id).length;
      return {
        sport_id: sport.id,
        sport_name: sport.name,
        used,
        limit,
        remaining: Math.max(0, limit - used),
      };
    });
  const venues =
    db.settings.quota_scope === 'per_court'
      ? db.venues
          .filter((v) => v.is_active)
          .map((venue) => {
            const sport = findSport(venue.sport_id)!;
            const limit = effectiveQuota(sport);
            const used = mine.filter((b) => b.venue_id === venue.id).length;
            return {
              venue_id: venue.id,
              name: venue.name,
              used,
              limit,
              remaining: Math.max(0, limit - used),
            };
          })
      : [];
  return {
    date,
    quota_scope: db.settings.quota_scope,
    sports,
    venues,
    max_courts_per_day: db.settings.max_courts_per_day,
    courts_used: new Set(mine.map((b) => b.venue_id)).size,
  };
}

/** Has the student (or staff member, ADR-017) used their limit for this venue/sport on this date? */
export function isLimitReached(user: DbUser, venueId: number, date: string): boolean {
  const venue = findVenue(venueId);
  if (!venue) return true;
  const sport = findSport(venue.sport_id)!;
  const mine = countingBookings(user.id, date);
  const limit = effectiveQuota(sport);
  const used =
    db.settings.quota_scope === 'per_court'
      ? mine.filter((b) => b.venue_id === venueId).length
      : mine.filter((b) => b.sport_id === sport.id).length;
  if (used >= limit) return true;
  const maxCourts = db.settings.max_courts_per_day;
  if (maxCourts !== null) {
    const courts = new Set(mine.map((b) => b.venue_id));
    if (!courts.has(venueId) && courts.size >= maxCourts) return true;
  }
  return false;
}

/* ───────────────────────────── Slot grid (per-user state) ───────────────────────────── */

/**
 * The API's `is_past` (business rule 3): a slot is over once fewer than `cutoffMins` minutes are
 * left before its end, and always at its end, even with a cut-off of 0.
 */
export function slotIsOver(now: Date | string, end: Date | string, cutoffMins: number): boolean {
  const leftMs = new Date(end).getTime() - new Date(now).getTime();
  return leftMs <= 0 || leftMs < cutoffMins * 60_000;
}

/**
 * Server-side state derivation (brief §1): mine → past → blocked → full → limit → last → open.
 * A slot is "past" once fewer than walk_in_cutoff_mins remain (business rule 3).
 */
/**
 * An instant as the API (Pydantic) writes it: ISO 8601 in IST with the `+05:30` offset, with
 * microseconds only when there are any ("2026-12-12T16:00:00+05:30", "…T14:20:05.123000+05:30").
 */
export function toIstIso(value: string | Date): string {
  const ms = typeof value === 'string' ? Date.parse(value) : value.getTime();
  const shifted = new Date(ms + IST_OFFSET_MINUTES * 60_000).toISOString(); // …T14:20:05.123Z
  const fraction = shifted.slice(20, 23) === '000' ? '' : `.${shifted.slice(20, 23)}000`;
  return `${shifted.slice(0, 19)}${fraction}+05:30`;
}

export function buildSlotGrid(user: DbUser | null, sportId: number, date: string): SlotGrid | null {
  const sport = findSport(sportId);
  if (!sport || !sport.is_active) return null;
  const now = mockNow();
  // Courts by name, then id, like the API (#165).
  const venues = db.venues
    .filter((v) => v.sport_id === sportId && v.is_active)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);

  return {
    date,
    // Whole seconds, like the API's IstDateTime (#54).
    server_time: toIstIso(new Date(Math.floor(now.getTime() / 1000) * 1000)),
    sport_id: sportId,
    venues: venues.map((venue) => ({
      venue_id: venue.id,
      name: venue.name,
      capacity: venue.capacity,
      slots: slotWindows(date, sport).map(({ start, end }): Slot => {
        const confirmed = confirmedInSlot(venue.id, start);
        const myBooking = user ? confirmed.find((b) => b.user_id === user.id) : undefined;
        const block = blockFor(venue.id, start, end);
        const bookedCount = confirmed.length;
        const spotsLeft = Math.max(0, venue.capacity - bookedCount);

        // The API's order (booking-engine.md §1, #165): blocked > mine > past > full > limit >
        // open. Capacity is always 1, so 'last' never appears.
        let state: SlotState;
        if (block) state = 'blocked';
        else if (myBooking) state = 'mine';
        else if (slotIsOver(now, end, db.settings.walk_in_cutoff_mins)) state = 'past';
        else if (spotsLeft === 0) state = 'full';
        else if (user && isLimitReached(user, venue.id, date)) state = 'limit';
        else state = 'open';

        return {
          start,
          end,
          capacity: venue.capacity,
          booked_count: bookedCount,
          spots_left: spotsLeft,
          state,
          is_mine: Boolean(myBooking),
          my_booking_id: myBooking?.id ?? null,
          block_reason: block?.reason ?? null,
        };
      }),
    })),
  };
}

/* ───────────────────────────── Self-cancel rules ───────────────────────────── */

/**
 * Rule 6: a student may cancel their own CONFIRMED booking when
 *   - `now < start_time` AND `start_time − now >= self_cancel_cutoff_mins` (a cutoff of 0 means
 *     "any time strictly before the start" — exactly at the start is too late), OR
 *   - within the 3-minute grace after `created_at` (`now − created_at <= 3 min`) while
 *     `now < end_time`, so a walk-in booking made mid-slot can still be undone.
 * `undoUntil` = created_at + 3 min, capped at end_time. A cancelled (non-CONFIRMED) booking
 * can't be cancelled again: the owner's own repeat cancel is answered 200 with the booking as
 * stored (idempotent, review of #354), and a booking cancelled by staff or a block gets
 * 409 BOOKING_ALREADY_CANCELLED, checked before this window.
 */
export function cancelWindow(booking: DbBooking) {
  const { enable_self_cancellation, self_cancel_cutoff_mins } = db.settings;
  const start = new Date(booking.start_time);
  const end = new Date(booking.end_time);
  const undoEnd = addMinutes(booking.created_at, SELF_CANCEL_GRACE_MINS);
  const undoUntil = undoEnd < end ? undoEnd : end;
  const cancelUntil = enable_self_cancellation ? addMinutes(start, -self_cancel_cutoff_mins) : null;
  const now = mockNow();
  const byCutoff = cancelUntil !== null && now < start && now <= cancelUntil;
  const byGrace = now <= undoUntil && now < end;
  const canCancel =
    enable_self_cancellation && booking.status === 'CONFIRMED' && (byCutoff || byGrace);
  return { cancelUntil, undoUntil, canCancel };
}

/* ───────────────────────────── Office cancellations ───────────────────────────── */

/**
 * `cancellation_reason` for every CANCELLED_BY_ADMIN booking (database.md): staff override and
 * blocks store the staff's own words; the other causes store a human-readable sentence (the real
 * API emails the same text), and verification expiry stores the code `VERIFICATION_EXPIRED`.
 */
export const OFFICE_CANCEL_REASON = {
  // backend ACCESS_REVOKED_BOOKING_REASON (a backend test compares them).
  accessRevoked: 'Your access was stopped by the sports office.',
  // backend ID_PHOTOS_DELETED_BOOKING_REASON.
  idPhotosDeleted: 'Your ID photos were deleted at your request.',
  /** As the API words a closure (#236): the sport's or the court's own name, before any rename. */
  sportClosed: (sportName: string) => `The sports office has closed ${sportName} for bookings.`,
  courtClosed: (courtName: string) => `The sports office has closed ${courtName} for bookings.`,
  verificationExpired: VERIFICATION_EXPIRED,
} as const;

/** CANCELLED_BY_ADMIN + reason for these bookings (quota is restored by the status change). */
export function cancelByOffice(bookings: DbBooking[], reason: string) {
  const cancelledAt = mockNow().toISOString();
  for (const booking of bookings) {
    booking.status = 'CANCELLED_BY_ADMIN';
    booking.cancellation_reason = reason;
    booking.cancelled_at = cancelledAt;
  }
  return { bookings: bookings.length, students: new Set(bookings.map((b) => b.user_id)).size };
}

/**
 * The daily expiry sweep (booking-engine.md §6): APPROVED students whose `verified_until` is
 * before today become EXPIRED and each CONFIRMED booking dated after `verified_until` is
 * cancelled with reason VERIFICATION_EXPIRED. No email on the expiry day. Idempotent.
 */
export function runExpirySweep(): number {
  const today = mockToday();
  let cancelled = 0;
  for (const user of db.users) {
    if (user.role !== 'student' || user.verified_until === null) continue;
    if (user.verified_until >= today) continue;
    if (user.verification_status === 'APPROVED') user.verification_status = 'EXPIRED';
    if (user.verification_status !== 'EXPIRED') continue;
    const until = user.verified_until;
    cancelled += cancelByOffice(
      db.bookings.filter(
        (b) => b.user_id === user.id && b.status === 'CONFIRMED' && b.booking_date > until,
      ),
      OFFICE_CANCEL_REASON.verificationExpired,
    ).bookings;
  }
  return cancelled;
}

/* ───────────────────────────── DTO mappers ───────────────────────────── */

/**
 * Effective permissions as the server computes them (`permissions_for`), lowercase wire values,
 * sorted as `GET /me` sends them.
 */
export function permissionsFor(user: DbUser): string[] {
  if (!isStaffRole(user.role)) return [];
  return [...rolePermissions(user.role)].sort();
}

/** An @ahduni.edu.in address (the AU Google Workspace domain). */
export function isAuEmail(email: string): boolean {
  return email.toLowerCase().endsWith('@ahduni.edu.in');
}

/**
 * `GET /me` `can_book` (ADR-017, 19 Dec 2026): an approved, onboarded student whose access has not
 * ended, or a staff member with an @ahduni.edu.in account. A personal-account Super admin (listed
 * in `SUPER_ADMIN_EMAILS`, e.g. @gmail.com) never books.
 */
export function canBook(user: DbUser): boolean {
  if (isStaffRole(user.role)) return isAuEmail(user.email);
  return effectiveStatus(user) === 'APPROVED' && user.onboarding_complete;
}

/** `GET /me` (and `POST /auth/google`) body, shaped as in api-design.md. */
export function toMe(user: DbUser): Me {
  const s = db.settings;
  const staff = isStaffRole(user.role);
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name ?? user.email,
    role: user.role,
    // The effective status: an approval past verified_until reads EXPIRED before the sweep runs.
    verification_status: staff ? user.verification_status : effectiveStatus(user),
    verified_until: staff ? null : user.verified_until,
    onboarding_complete: staff ? true : user.onboarding_complete,
    settings: {
      opening_time: s.opening_time,
      closing_time: s.closing_time,
      slot_duration_mins: s.slot_duration_mins,
      block_granularity_mins: s.block_granularity_mins,
      max_block_series_days: s.max_block_series_days,
      quota_scope: s.quota_scope,
      max_courts_per_day: s.max_courts_per_day,
      enable_self_cancellation: s.enable_self_cancellation,
      self_cancel_cutoff_mins: s.self_cancel_cutoff_mins,
      advance_booking_days: s.advance_booking_days,
      default_daily_quota: s.default_daily_quota,
      walk_in_cutoff_mins: s.walk_in_cutoff_mins,
      verification_validity_months: s.verification_validity_months,
    },
    // Every key is always present (MeResponse); students get [] and null for staff-only values.
    permissions: permissionsFor(user),
    id_card_uploaded_at: staff ? null : toIst(user.id_card_uploaded_at),
    rejection:
      !staff && user.verification_status === 'REVOKED'
        ? {
            // Seeded rejections keep only the message; the API falls back to OTHER the same way.
            reason_code: user.rejection_code ?? 'OTHER',
            message: user.rejection_reason ?? '',
            rejected_at: toIst(user.rejected_at),
            allow_reupload: user.allow_reupload ?? true,
          }
        : null,
    // Students always; staff only when they can book (ADR-017): a personal-account Super admin
    // never books, so has no terms.
    terms:
      staff && !canBook(user)
        ? null
        : {
            current_version: currentMockTerms().version,
            accepted_version: user.terms_version,
            accepted_at: toIst(user.terms_accepted_at),
            privacy_current_version: currentMockPrivacyVersion(),
            privacy_accepted_version: user.privacy_version,
            privacy_accepted_at: toIst(user.privacy_accepted_at),
            must_accept: mustAcceptTerms(user),
          },
    can_book: canBook(user),
    // #43: the re-verify page's date and count, as the API computes them.
    ...expiryFields(user, staff),
  };
}

/** `expired_on` and `cancelled_after_expiry_count` of `GET /me` (#43). */
function expiryFields(user: DbUser, staff: boolean) {
  const expiredOn =
    !staff && effectiveStatus(user) === 'EXPIRED' && user.verified_until !== null
      ? user.verified_until
      : null;
  const cancelled =
    expiredOn === null
      ? 0
      : db.bookings.filter(
          (b) =>
            b.user_id === user.id &&
            b.status === 'CANCELLED_BY_ADMIN' &&
            b.cancellation_reason === VERIFICATION_EXPIRED &&
            b.booking_date > expiredOn,
        ).length;
  return { expired_on: expiredOn, cancelled_after_expiry_count: cancelled };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `last_application_event` (backend/app/services/terms.py): the latest of the last upload,
 * approval, rejection and, for an approved or expired student, the start (IST) of the day after
 * `verified_until`. An acceptance older than it was made for an earlier application. Epoch
 * milliseconds, or null when there is none.
 */
function lastApplicationEvent(user: DbUser): number | null {
  const events = [user.id_card_uploaded_at, user.approved_at, user.rejected_at]
    .filter((moment): moment is string => moment !== null)
    .map((moment) => Date.parse(moment));
  if (
    user.verified_until !== null &&
    (user.verification_status === 'APPROVED' || user.verification_status === 'EXPIRED')
  ) {
    events.push(Date.parse(`${user.verified_until}T00:00:00+05:30`) + DAY_MS);
  }
  return events.length > 0 ? Math.max(...events) : null;
}

/**
 * `terms.must_accept` (backend/app/services/terms.py `terms_acceptance_due`, ADR-014, decided
 * 18 Dec 2026): whether the student must accept the current terms before they send ID photos. The
 * rules come BEFORE the photos, every time. True whenever the current version is not accepted
 * (never, or new rules were published: any status). An approved student, or a waiting one with
 * photos on file, is not asked again for a version they accepted. Everyone else (a student who
 * has not sent photos, a rejected one, an expired one renewing) must have accepted after their
 * last upload, approval or rejection. An approval never clears the acceptance. Staff who can book
 * (ADR-017) only owe it while they have not accepted the current version.
 */
export function mustAcceptTerms(user: DbUser): boolean {
  // A new privacy notice asks everyone who plays again, whatever their status (22 Dec 2026).
  if ((!isStaffRole(user.role) || canBook(user)) && !privacyCurrent(user)) return true;
  // Staff who book accept the current version once (and again when new rules are published).
  if (isStaffRole(user.role)) return canBook(user) && !termsCurrent(user);
  if (!termsCurrent(user) || user.terms_accepted_at === null) return true;
  const status = effectiveStatus(user);
  if (status === 'APPROVED') return false;
  if (status === 'PENDING' && user.onboarding_complete) return false;
  const last = lastApplicationEvent(user);
  return last !== null && Date.parse(user.terms_accepted_at) < last;
}

/**
 * `terms_accepted_for_approval` (backend/app/services/terms.py): what an approval, a bulk
 * approval and a renewal at the desk need. Any agreement on file, in any version and from any
 * time: rules published after the student agreed never block the desk (open item 23), and
 * "Extend access" on an EXPIRED student needs no new agreement after the access ended (product
 * owner, 19 Dec 2026). Only a student with none at all is held. Booking still needs the current
 * version (`termsCurrent`).
 */
export function termsAcceptedForApproval(user: DbUser): boolean {
  return user.terms_accepted_at !== null;
}

/**
 * `load_current_privacy_version` (backend/app/services/terms.py): the latest published notice,
 * else `built-in`.
 */
export function currentMockPrivacyVersion(): string {
  return db.privacyVersions.at(-1)?.version ?? MOCK_BUILT_IN_PRIVACY_VERSION;
}

/** The user has agreed to the current privacy notice (what booking needs too, 22 Dec 2026). */
export function privacyCurrent(user: DbUser): boolean {
  return user.privacy_accepted_at !== null && user.privacy_version === currentMockPrivacyVersion();
}

/** The student has accepted the current version of the terms (what booking needs). */
export function termsCurrent(user: DbUser): boolean {
  return user.terms_accepted_at !== null && user.terms_version === currentMockTerms().version;
}

export function toBooking(booking: DbBooking): Booking {
  const venue = findVenue(booking.venue_id)!;
  const sport = findSport(booking.sport_id)!;
  // Exactly the fields of the real `BookingOut` (#169, #52), times in IST. The cancel window
  // comes from cancelWindow(), the rule the cancel handler uses (like the API).
  const window = cancelWindow(booking);
  const enabled = db.settings.enable_self_cancellation;
  return {
    id: booking.id,
    user_id: booking.user_id,
    venue_id: venue.id,
    venue_name: venue.name,
    sport_id: sport.id,
    sport_name: sport.name,
    booking_date: booking.booking_date,
    start_time: toIstIso(booking.start_time),
    end_time: toIstIso(booking.end_time),
    status: booking.status,
    spot_no: booking.spot_no,
    player_count: booking.player_count ?? null,
    cancellation_reason: booking.cancellation_reason,
    // An `IstDateTime` like start_time: whole seconds (the API drops the fraction).
    cancelled_at: booking.cancelled_at
      ? toIstIso(new Date(Math.floor(Date.parse(booking.cancelled_at) / 1000) * 1000))
      : null,
    created_at: toIstIso(booking.created_at),
    booked_count: confirmedInSlot(venue.id, booking.start_time).length,
    capacity: venue.capacity,
    cancel_until: window.cancelUntil ? toIstIso(window.cancelUntil) : null,
    undo_until: enabled ? toIstIso(window.undoUntil) : null,
    can_cancel: window.canCancel,
  };
}

/** The API's month rule (`lib/time`), re-exported for the mock handlers and their tests. */
export { addMonths };

/** What approving today would store (ADR-012): today + `verification_validity_months`. */
export function proposedVerifiedUntil(): { date: string; source: ProposedUntilSource } {
  return {
    date: addMonths(mockToday(), db.settings.verification_validity_months),
    source: 'validity_months',
  };
}

/** The effective status: an approval past `verified_until` reads `EXPIRED` (api-design.md). */
export function effectiveStatus(user: DbUser, today = mockToday()): VerificationStatus {
  return user.verification_status === 'APPROVED' &&
    user.verified_until !== null &&
    user.verified_until < today
    ? 'EXPIRED'
    : user.verification_status;
}

/** A staff member named on a student. The seed only keeps the name, so look the id up by it. */
function staffRef(name: string | null): StaffRef | null {
  if (!name) return null;
  const staff = db.users.find((u) => isStaffRole(u.role) && u.full_name === name);
  return { id: staff?.id ?? `staff-${name.toLowerCase().replace(/\W+/g, '-')}`, full_name: name };
}

/** The API sends timestamps in IST (`2026-12-11T14:10:00+05:30`); the seed mixes in UTC ones. */
const toIst = (iso: string | null) =>
  iso === null ? null : istDateTime(toIstDateString(iso), toIstTimeString(iso));

/** One student as `GET /admin/users` lists them (`AdminStudent`; never a stored file path). */
export function toAdminStudent(user: DbUser): AdminStudent {
  const status = effectiveStatus(user);
  // A re-upload keeps the last rejection (G16); only an approval clears it.
  const stored = {
    // Seeded rejections keep only the message; the API falls back to OTHER the same way.
    reason_code: user.rejection_code ?? 'OTHER',
    message: user.rejection_reason ?? '',
    rejected_at: toIst(user.rejected_at),
    rejected_by: staffRef(user.rejected_by_name),
    allow_reupload: user.allow_reupload ?? true,
  } as const;
  const rejectedBefore = Boolean(user.rejection_code ?? user.rejection_reason);
  const hasPhotos = user.id_card_uploaded_at !== null;
  const photoUrl = (side: 'front' | 'back') =>
    hasPhotos ? `/api/v1/admin/users/${user.id}/id-card/${side}` : null;
  const proposal = proposedVerifiedUntil();
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    verification_status: status,
    verified_until: user.verified_until,
    id_card_uploaded_at: toIst(user.id_card_uploaded_at),
    has_front_photo: hasPhotos,
    has_back_photo: hasPhotos,
    front_photo_url: photoUrl('front'),
    back_photo_url: photoUrl('back'),
    approved_at: toIst(user.approved_at),
    approved_by: staffRef(user.approved_by_name),
    rejection: status === 'REVOKED' ? { ...stored } : null,
    previous_rejection: status === 'PENDING' && rejectedBefore ? { ...stored } : null,
    proposed_verified_until: proposal.date,
    proposed_verified_until_source: proposal.source,
  };
}

export { initialsOf };

/* ───────────────────────────── Staff Home summary ───────────────────────────── */

/** "Badminton · Court 2", as `upcoming_blocks.items[].venue_names` names a court. */
const courtLabelOf = (venueId: number) => {
  const venue = findVenue(venueId);
  // A block can outlive its court when a Super admin retires courts or an empty-state test clears them.
  if (!venue) return `Court ${venueId}`;
  return `${findSport(venue.sport_id)?.name ?? 'Sport'} · ${venue.name}`;
};

/**
 * `GET /admin/home` for `user`, as `get_staff_home` builds it (api-design.md "Home & Numbers"):
 * every key is present, a card the role can't act on is `null`, times are IST.
 */
export function buildStaffHomeSummary(user: DbUser): StaffHomeSummary {
  const now = mockNow();
  const nowMs = now.getTime();
  const today = mockToday();
  const perms = isStaffRole(user.role) ? rolePermissions(user.role) : new Set();
  const byName = (a: string, b: string) => a.localeCompare(b);

  // Active courts of active sports, by sport name then court name, with today's open slots.
  const courts = db.venues
    .filter((v) => v.is_active && findSport(v.sport_id)?.is_active)
    .map((venue) => ({ venue, sport: findSport(venue.sport_id)! }))
    .sort((a, b) => byName(a.sport.name, b.sport.name) || byName(a.venue.name, b.venue.name));
  const openSlots = courts.flatMap(({ venue, sport }) =>
    slotWindows(today, sport)
      .filter((w) => !blockFor(venue.id, w.start, w.end))
      .map((w) => {
        const booked = confirmedInSlot(venue.id, w.start).length;
        return { venue, sport, ...w, booked, left: Math.max(0, venue.capacity - booked) };
      }),
  );

  // starting_soon: the earliest open slot start strictly after now, today, on every court.
  const later = openSlots.filter((slot) => ts(slot.start) > nowMs);
  const nextStart = later.map((slot) => slot.start).sort((a, b) => ts(a) - ts(b))[0];
  const soon = nextStart ? later.filter((slot) => ts(slot.start) === ts(nextStart)) : [];

  const todays = db.bookings.filter((b) => b.booking_date === today);
  const lastWeek = addDays(today, -7);
  const played = (b: DbBooking) => b.status === 'CONFIRMED';
  const onCourt = todays.filter(
    (b) => b.status === 'CONFIRMED' && ts(b.start_time) <= nowMs && nowMs < ts(b.end_time),
  );
  const lastReminderDay = addDays(today, db.settings.expiry_reminder_days);

  const summary: StaffHomeSummary = {
    date: today,
    server_time: toIstIso(now),
    ids_waiting: null,
    starting_soon: nextStart
      ? {
          start: toIstIso(nextStart),
          games: soon.filter((slot) => slot.booked > 0).length,
          courts_free: soon.filter((slot) => slot.booked === 0).length,
          slots: soon.map((slot) => ({
            venue_id: slot.venue.id,
            venue_name: slot.venue.name,
            sport_id: slot.sport.id,
            sport_name: slot.sport.name,
            end: toIstIso(slot.end),
            capacity: slot.venue.capacity,
            booked_count: slot.booked,
            spots_left: slot.left,
          })),
        }
      : null,
    upcoming_blocks: null,
    today: {
      bookings_today: todays.filter(played).length,
      bookings_same_weekday_last_week: db.bookings.filter(
        (b) => b.booking_date === lastWeek && played(b),
      ).length,
      courts_in_use_now: new Set(onCourt.map((b) => b.venue_id)).size,
      courts_active: courts.length,
      cancellations_today: todays.filter(
        (b) => b.status === 'CANCELLED_BY_USER' || b.status === 'CANCELLED_BY_ADMIN',
      ).length,
      // Open slots with no booking that students can still take (business rule 3: the walk-in
      // cut-off).
      free_times_today: openSlots.filter(
        (slot) => slot.booked === 0 && !slotIsOver(now, slot.end, db.settings.walk_in_cutoff_mins),
      ).length,
      access_ending_soon: db.users.filter(
        (u) =>
          u.role === 'student' &&
          effectiveStatus(u, today) === 'APPROVED' &&
          u.verified_until !== null &&
          u.verified_until >= today &&
          u.verified_until <= lastReminderDay,
      ).length,
      players_today: todays.filter(played).reduce((sum, b) => sum + (b.player_count ?? 0), 0),
    },
  };

  if (perms.has('review_ids')) {
    // The same queue as GET /admin/users: PENDING students who finished onboarding.
    const waiting = db.users.filter(
      (u) => u.role === 'student' && u.onboarding_complete && u.verification_status === 'PENDING',
    );
    const oldest = waiting.map((u) => u.id_card_uploaded_at!).sort((a, b) => ts(a) - ts(b))[0];
    summary.ids_waiting = {
      count: waiting.length,
      oldest_waiting_since: oldest ? toIstIso(oldest) : null,
    };
  }

  if (perms.has('block_courts')) {
    // Blocks not ended that start within 7 days; rows with the same date, times and reason are
    // one item (a block saved on several courts), ordered by start, then end and reason.
    const horizon = nowMs + 7 * 24 * 60 * 60_000;
    const groups = new Map<string, DbBlock[]>();
    for (const row of db.blocks) {
      if (ts(row.end_time) <= nowMs || ts(row.start_time) >= horizon) continue;
      const key = `${row.block_date}|${ts(row.start_time)}|${ts(row.end_time)}|${row.reason}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const items = [...groups.values()]
      .map((rows) =>
        [...rows].sort((a, b) => byName(courtLabelOf(a.venue_id), courtLabelOf(b.venue_id))),
      )
      .sort(
        (a, b) =>
          ts(a[0].start_time) - ts(b[0].start_time) ||
          ts(a[0].end_time) - ts(b[0].end_time) ||
          byName(a[0].reason, b[0].reason),
      );
    summary.upcoming_blocks = {
      count_next_7_days: items.length,
      items: items.slice(0, 3).map((rows) => {
        const ids = new Set(rows.map((r) => r.id));
        const series = new Set(rows.map((r) => r.recurrence_group_id));
        return {
          block_ids: rows.map((r) => r.id),
          recurrence_group_id: series.size === 1 ? [...series][0] : null,
          block_date: rows[0].block_date,
          start: toIstIso(rows[0].start_time),
          end: toIstIso(rows[0].end_time),
          reason: rows[0].reason,
          venue_names: rows.map((r) => courtLabelOf(r.venue_id)),
          // Distinct students these block rows cancelled (G39: by block, not by matching words).
          students_notified: new Set(
            db.bookings
              .filter((b) => b.cancelled_by_block_id && ids.has(b.cancelled_by_block_id))
              .map((b) => b.user_id),
          ).size,
        };
      }),
    };
  }

  return summary;
}
