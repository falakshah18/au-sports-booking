/**
 * Staff day-to-day operations (api-design.md "Home & Numbers", "Today & Bookings", "ID Checks",
 * "History"). Implemented here: GET /admin/home (it also feeds the ID checks badge), the Today
 * board + rosters + booking overrides, and the ID checks endpoints (`/admin/users*`).
 * History & analytics are left to the History page agent (see the TODO section at the end).
 *
 * Guards: requireStaff('<PERMISSION>') (src/auth/permissions.ts) → 403 FORBIDDEN_ROLE;
 * checkCsrf(request) on mutations; logAudit({...}) after every staff mutation.
 * Time: mockNow() / mockToday(). Error envelope: apiError(status, code, message).
 */
import { http, HttpResponse } from 'msw';
import type {
  BookingOverrideInput,
  BookingOverrideResult,
  BulkApproveInput,
  BulkApproveResult,
  RosterCourt,
  RosterPlayer,
  RosterSlot,
  SlotRoster,
  TodayBoard,
  AdminStudentList,
  StudentListStatus,
  RejectionCode,
  Venue,
  VerificationStatus,
} from '@/lib/api/types';
import {
  addDays,
  addMinutes,
  formatLongDate,
  formatTime,
  istDateTime,
  toIstDateString,
  toIstTimeString,
} from '@/lib/time';
import { cleanReason, visibleLength } from '@/features/verifications/verificationModel';
import {
  CANCEL_REASON_MAX_LENGTH,
  CANCEL_REASON_MIN_LENGTH,
  validCancelReason,
} from '@/features/today/boardModel';
import { mockNow, mockToday } from '../clock';
import { db, idCardSvg, logAudit, type DbBooking, type DbUser } from '../db';
import {
  addMonths,
  blockFor,
  buildStaffHomeSummary,
  cancelByOffice,
  confirmedInSlot,
  effectiveStatus,
  findProgram,
  findSport,
  findUser,
  findVenue,
  nextSpotNo,
  OFFICE_CANCEL_REASON,
  proposedVerifiedUntil,
  slotWindows,
  toAdminStudent,
  initialsOf,
} from '../rules';
import { currentMockTerms } from '../terms';
import { api, apiError, checkCsrf, paginate, readJson, requireStaff } from '../utils';
import { ADMISSION_YEAR_LOOKBACK, GRADUATION_YEAR_LOOKAHEAD } from './student';

const ts = (iso: string) => Date.parse(iso);

/** `terms_current` (backend/app/services/terms.py): approval needs the current version (#150). */
const acceptedCurrentTerms = (student: DbUser) =>
  student.terms_accepted_at !== null && student.terms_version === currentMockTerms().version;
const TERMS_NOT_ACCEPTED_MESSAGE =
  "This student hasn't accepted the current terms and conditions. Ask them to send their details and photos again.";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** ISO timestamp with the IST offset (same style as the seed: `2026-12-11T14:10:00+05:30`). */
function toIstIso(value: Date | string): string {
  return istDateTime(toIstDateString(value), toIstTimeString(value));
}

/** The real API's `200` (api-design.md): the booking and its slot's new counts. */
function overrideResult(booking: DbBooking, venue: Venue): BookingOverrideResult {
  const booked = confirmedInSlot(venue.id, booking.start_time).length;
  return {
    booking: {
      id: booking.id,
      status: booking.status,
      spot_no: booking.spot_no,
      no_show_at: booking.no_show_at ? toIstIso(booking.no_show_at) : null,
      no_show_by_name: booking.no_show_at ? booking.no_show_by_name : null,
      cancellation_reason: booking.cancellation_reason,
    },
    slot: {
      venue_id: venue.id,
      start: toIstIso(booking.start_time),
      end: toIstIso(booking.end_time),
      capacity: venue.capacity,
      booked_count: booked,
      spots_left: Math.max(venue.capacity - booked, 0),
      no_show_count: playersInSlot(venue.id, booking.start_time).filter(
        (b) => b.status === 'NO_SHOW',
      ).length,
    },
  };
}

const OVERRIDE_ACTIONS = new Set(['NO_SHOW', 'UNDO_NO_SHOW', 'CANCEL']);
const OVERRIDE_FIELDS = new Set(['action', 'reason']);
const NOTE_MAX_LENGTH = 500;

function actorName(user: DbUser): string {
  return user.full_name ?? user.email;
}

/* ───────────────────────────── Today board helpers ───────────────────────────── */

/** CONFIRMED + NO_SHOW bookings in a slot, in booking order (cancelled ones are not listed). */
function playersInSlot(venueId: number, start: string): DbBooking[] {
  const t = ts(start);
  return db.bookings
    .filter(
      (b) =>
        b.venue_id === venueId &&
        ts(b.start_time) === t &&
        (b.status === 'CONFIRMED' || b.status === 'NO_SHOW'),
    )
    .sort((a, b) => ts(a.created_at) - ts(b.created_at));
}

function toRosterPlayer(booking: DbBooking): RosterPlayer {
  const student = findUser(booking.user_id);
  return {
    booking_id: booking.id,
    user_id: booking.user_id,
    full_name: student?.full_name ?? null,
    initials: initialsOf(student?.full_name ?? student?.email ?? '?'),
    email: student?.email ?? '',
    program: findProgram(student?.program_id ?? null),
    admission_year: student?.admission_year ?? null,
    graduation_year: student?.graduation_year ?? null,
    spot_no: booking.spot_no,
    status: booking.status === 'NO_SHOW' ? 'NO_SHOW' : 'CONFIRMED',
    no_show_at: booking.no_show_at,
    no_show_by_name: booking.no_show_by_name,
    created_at: booking.created_at,
  };
}

function rosterSlot(venue: Venue, start: string, end: string, outsideHours = false): RosterSlot {
  const booked = confirmedInSlot(venue.id, start).length;
  const block = blockFor(venue.id, start, end);
  const players = playersInSlot(venue.id, start).map(toRosterPlayer);
  const nowMs = mockNow().getTime();
  return {
    start,
    end,
    capacity: venue.capacity,
    booked_count: booked,
    spots_left: Math.max(0, venue.capacity - booked),
    no_show_count: players.filter((p) => p.status === 'NO_SHOW').length,
    block_reason: block?.reason ?? null,
    no_show_allowed_from: toIstIso(addMinutes(start, db.settings.no_show_after_mins)),
    is_now: ts(start) <= nowMs && nowMs < ts(end),
    is_past: ts(end) <= nowMs,
    outside_hours: outsideHours,
    players,
  };
}

/**
 * Like the API (#190): a CONFIRMED or NO_SHOW booking that overlaps no slot of today's pattern
 * (kept after the hours or the slot length changed) gets its own segment, one per start, ending at
 * the latest end among them, flagged `outside_hours`.
 */
function rosterSlots(venue: Venue, date: string): RosterSlot[] {
  const windows = slotWindows(date, findSport(venue.sport_id)!);
  const kept = new Map<number, { start: string; end: string }>();
  for (const b of db.bookings) {
    if (b.venue_id !== venue.id || b.booking_date !== date) continue;
    if (b.status !== 'CONFIRMED' && b.status !== 'NO_SHOW') continue;
    const overlaps = windows.some(
      (w) => ts(b.start_time) < ts(w.end) && ts(b.end_time) > ts(w.start),
    );
    if (overlaps) continue;
    const seen = kept.get(ts(b.start_time));
    if (!seen || ts(b.end_time) > ts(seen.end)) {
      kept.set(ts(b.start_time), { start: b.start_time, end: b.end_time });
    }
  }
  return [
    ...windows.map(({ start, end }) => rosterSlot(venue, start, end)),
    ...[...kept.values()].map(({ start, end }) => rosterSlot(venue, start, end, true)),
  ].sort((a, b) => ts(a.start) - ts(b.start));
}

/**
 * Like the API's `list_board_courts`: every open court of an open sport, plus any other court
 * (closed itself, or under a closed sport) that holds bookings on `date` (closing never cancels
 * games already played), ordered by sport name, then court name, ids breaking ties.
 */
function boardVenues(date: string, sportId: number | null): Venue[] {
  const sportOf = (v: Venue) => findSport(v.sport_id);
  return db.venues
    .filter((v) => sportId === null || v.sport_id === sportId)
    .filter((v) => {
      if (v.is_active && sportOf(v)?.is_active) return true;
      return db.bookings.some(
        (b) =>
          b.venue_id === v.id &&
          b.booking_date === date &&
          (b.status === 'CONFIRMED' || b.status === 'NO_SHOW'),
      );
    })
    .sort(
      (a, b) =>
        sportOf(a)!.name.localeCompare(sportOf(b)!.name) ||
        a.sport_id - b.sport_id ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    );
}

function rosterCourt(venue: Venue, date: string): RosterCourt {
  const sport = findSport(venue.sport_id)!;
  return {
    venue_id: venue.id,
    venue_name: venue.name,
    sport_id: sport.id,
    sport_name: sport.name,
    capacity: venue.capacity,
    is_active: venue.is_active && sport.is_active,
    slots: rosterSlots(venue, date),
  };
}

/* ───────────────────────────── ID check helpers ───────────────────────────── */

/*
 * ID checks: which endpoints the real API has (the mock serves all of them, in the API's shapes,
 * so the page needs no change when the `idChecks` mock area is switched off under #84):
 *
 * | Endpoint                                      | Real API                          |
 * | GET /admin/users, GET /admin/users/{id}       | on main (#159, #180)              |
 * | GET /admin/users/{id}/id-card/{side}          | on main (#161)                    |
 * | PATCH /admin/users/{id}/status APPROVED       | on main (#162)                    |
 * | PATCH /admin/users/{id}/status REVOKED reject | PR #163 (waiting students only)   |
 * | PATCH .../status REVOKED, stop access         | built (#42)                       |
 * | POST /admin/users/bulk-approve                | built (#41)                       |
 * | PATCH /admin/users/{id}/verification          | built (#42)                       |
 * | DELETE /admin/users/{id}/id-card              | not built (#44): mock only        |
 */

const LIST_STATUSES: readonly StudentListStatus[] = [
  'PENDING',
  'APPROVED',
  'REVOKED',
  'EXPIRED',
  'ALL',
];

/** The ID check waiting queue: PENDING students who finished onboarding (both photos on file). */
const isWaiting = (u: DbUser) =>
  u.role === 'student' && u.verification_status === 'PENDING' && u.onboarding_complete;

function findStudent(id: unknown): DbUser | undefined {
  const user = findUser(String(id));
  return user?.role === 'student' ? user : undefined;
}

/** Cancel a student's CONFIRMED bookings that match `when` (admin cancellation with a reason). */
function cancelStudentBookings(
  userId: string,
  when: (b: DbBooking) => boolean,
  reason: string,
): number {
  return cancelByOffice(
    db.bookings.filter((b) => b.user_id === userId && b.status === 'CONFIRMED' && when(b)),
    reason,
  ).bookings;
}

/** The approver saw other photos than the ones on file now (compared as instants, as the API does). */
function photosChanged(student: DbUser, seen: string | null | undefined): boolean {
  if (seen === undefined || seen === null) return false;
  const current = student.id_card_uploaded_at;
  return current === null || Date.parse(current) !== Date.parse(seen);
}

function approveStudent(student: DbUser, until: string, actor: DbUser): void {
  const before = {
    verification_status: student.verification_status,
    verified_until: student.verified_until,
  };
  student.verification_status = 'APPROVED';
  student.verified_until = until;
  student.approved_by_name = actorName(actor);
  student.approved_at = toIstIso(mockNow());
  student.rejection_reason = null;
  student.rejection_code = null;
  student.rejected_at = null;
  student.rejected_by_name = null;
  student.allow_reupload = true;
  student.is_resubmission = false;
  logAudit({
    actor_id: actor.id,
    actor_name: actorName(actor),
    action_type: 'ID_APPROVED',
    target_type: 'user',
    target_id: student.id,
    summary: `${actorName(actor)} approved ${student.full_name}'s ID (access until ${formatLongDate(until)}).`,
    details: { before, after: { verification_status: 'APPROVED', verified_until: until } },
  });
  // The real API also queues the approval email here (business rule 7).
}

const notAStudent = () => apiError(404, 'NOT_FOUND', 'Student not found.');

/**
 * `_use_up_terms` (services/admin_users.py, decision R6): a renewal at the desk clears the stored
 * acceptance, so `GET /me` `terms.must_accept` is true and booking waits for `POST /me/terms`.
 */
function useUpTerms(student: DbUser): void {
  student.terms_accepted_at = null;
  student.terms_version = null;
}
const invalid = (message: string) => apiError(422, 'VALIDATION_ERROR', message);

/** An ISO 8601 date-time with a UTC offset (`Z` or `+05:30`), as Pydantic's `AwareDatetime`. */
function isAwareDateTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

/** A real calendar day written `YYYY-MM-DD` (not 2027-02-30 or 2027-13-01), as Pydantic's `date`. */
function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * A typed `verified_until` must be a real date (else `422 VALIDATION_ERROR`, as the API's body
 * parsing does) from today to 60 months ahead (end-of-month clamp, as the API's add_months), else
 * `400 VERIFICATION_EXPIRY_REQUIRED` (#148: the code now only means "picked date out of range";
 * the 60-month cap, the longest renewal period, was decided on 13 Dec 2026).
 */
function expiryOutOfRange(until: unknown): Response | null {
  if (!isRealDate(until)) return invalid('Use a YYYY-MM-DD date.');
  const today = mockToday();
  const latest = addMonths(today, 60);
  if (until >= today && until <= latest) return null;
  return apiError(
    400,
    'VERIFICATION_EXPIRY_REQUIRED',
    'Pick an expiry date from today to 5 years ahead.',
  );
}

/* ───────────────────────────── Handlers ───────────────────────────── */

export const staffOpsHandlers = [
  /* ── Home (owner: staff-home page · AD01, AD10, AM01) ─────────────────────────────────── */
  /** [All staff] — ids_waiting only for ID approvers, upcoming_blocks only for roles with block_courts. */
  http.get(api('/admin/home'), () => {
    const user = requireStaff('view_dashboard');
    if (user instanceof Response) return user;
    return HttpResponse.json(buildStaffHomeSummary(user));
  }),

  /* ── Today & bookings (owner: today page · AD02, AD11, AM02, AM03, AM12) ───────────────── */
  /** [All staff] Today board: every court and slot with its players. */
  http.get(api('/admin/bookings/today'), ({ request }) => {
    const user = requireStaff('view_bookings');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const date = url.searchParams.get('date') || mockToday();
    const sportParam = url.searchParams.get('sport_id');
    const sportId = sportParam ? Number(sportParam) : null;
    if (sportId !== null && !findSport(sportId)) {
      return apiError(404, 'NOT_FOUND', "We couldn't find that sport.");
    }
    const venues = boardVenues(date, sportId).map((v) => rosterCourt(v, date));
    const board: TodayBoard = {
      date,
      server_time: toIstIso(mockNow()),
      // The earliest start of a slot being played now (an outside-hours segment can be earlier).
      now_slot_start:
        venues
          .flatMap((v) => v.slots)
          .filter((slot) => slot.is_now)
          .map((slot) => slot.start)
          .sort((a, b) => ts(a) - ts(b))[0] ?? null,
      venues,
    };
    return HttpResponse.json(board);
  }),

  /** [All staff] Roster for one court and slot. */
  http.get(api('/admin/bookings/roster'), ({ request }) => {
    const user = requireStaff('view_bookings');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const venue = findVenue(Number(url.searchParams.get('venue_id')));
    const start = url.searchParams.get('start') ?? '';
    if (!venue) return apiError(404, 'NOT_FOUND', 'Court not found.');
    const sport = findSport(venue.sport_id)!;
    const slot = Number.isNaN(ts(start))
      ? undefined
      : rosterSlots(venue, toIstDateString(start)).find((s) => ts(s.start) === ts(start));
    if (!slot) return apiError(404, 'NOT_FOUND', 'There is no slot at that time.');
    const roster: SlotRoster = {
      ...slot,
      venue_id: venue.id,
      venue_name: venue.name,
      sport_id: sport.id,
      sport_name: sport.name,
      server_time: toIstIso(mockNow()),
    };
    return HttpResponse.json(roster);
  }),

  /** [SA, RA] NO_SHOW | UNDO_NO_SHOW | CANCEL (booking-engine.md §4). */
  http.post(api('/admin/bookings/:id/override'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_bookings');
    if (user instanceof Response) return user;
    const body = await readJson<Partial<BookingOverrideInput> & Record<string, unknown>>(request);
    // Like the API's schema (extra="forbid"): unknown action or field, or a non-string reason.
    if (
      !body ||
      typeof body !== 'object' ||
      !OVERRIDE_ACTIONS.has(String(body.action)) ||
      Object.keys(body).some((key) => !OVERRIDE_FIELDS.has(key)) ||
      (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string')
    ) {
      return apiError(422, 'VALIDATION_ERROR', 'Check the action and reason, then try again.');
    }
    const booking = db.bookings.find((b) => b.id === String(params.id));
    if (!booking) return apiError(404, 'NOT_FOUND', "We couldn't find that booking.");

    const now = mockNow();
    const venue = findVenue(booking.venue_id)!;
    const sport = findSport(booking.sport_id)!;
    const studentName = findUser(booking.user_id)?.full_name ?? 'a player';
    const where = `${sport.name} ${venue.name} (${formatTime(booking.start_time)})`;
    const actor = actorName(user);
    // The optional no-show note (audit row only): cleaned, at most 500 characters, blank = none.
    const note = typeof body.reason === 'string' ? cleanReason(body.reason) : '';
    if (body.action !== 'CANCEL' && [...note].length > NOTE_MAX_LENGTH) {
      return apiError(
        400,
        'INVALID_OVERRIDE',
        `Keep the note to ${NOTE_MAX_LENGTH} characters of plain text.`,
      );
    }

    // Each action rechecks the booking's status (the real API locks the row): if a student's
    // self-cancel or another staff action got there first, the loser gets 400 INVALID_OVERRIDE.
    switch (body.action) {
      case 'NO_SHOW': {
        if (booking.status !== 'CONFIRMED') {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            'Only a confirmed booking can be marked as a no-show.',
          );
        }
        if (booking.booking_date !== mockToday()) {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            'A no-show can only be marked on the day of the game.',
          );
        }
        const allowedFrom = addMinutes(booking.start_time, db.settings.no_show_after_mins);
        if (now < allowedFrom) {
          return apiError(
            400,
            'NO_SHOW_TOO_EARLY',
            `A no-show can be marked ${db.settings.no_show_after_mins} minutes after the game starts.`,
            { allowed_from: toIstIso(allowedFrom) },
          );
        }
        booking.status = 'NO_SHOW';
        booking.no_show_at = toIstIso(now);
        booking.no_show_by_name = actor;
        logAudit({
          actor_id: user.id,
          actor_name: actor,
          action_type: 'BOOKING_NO_SHOW',
          target_type: 'booking',
          target_id: booking.id,
          summary: `${actor} marked ${studentName} as no-show on ${where}.`,
          details: {
            before: { status: 'CONFIRMED', spot_no: booking.spot_no },
            after: { status: 'NO_SHOW' },
            student_id: booking.user_id,
            ...(note ? { reason: note } : {}),
          },
        });
        break;
      }
      case 'UNDO_NO_SHOW': {
        if (booking.status !== 'NO_SHOW') {
          return apiError(400, 'INVALID_OVERRIDE', "This booking isn't marked as a no-show.");
        }
        // G17: until midnight IST of the game's day; after the game only a free spot is needed.
        if (booking.booking_date !== mockToday()) {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            'A no-show can only be undone on the day of the game, until midnight.',
          );
        }
        const running = now < new Date(booking.end_time);
        if (running && (!venue.is_active || !sport.is_active)) {
          return apiError(409, 'SLOT_UNAVAILABLE', "That court isn't available right now.");
        }
        const block = running
          ? blockFor(venue.id, booking.start_time, booking.end_time)
          : undefined;
        if (block) {
          return apiError(409, 'SLOT_UNAVAILABLE', `That slot is closed: ${block.reason}.`, {
            block_reason: block.reason,
          });
        }
        const player = findUser(booking.user_id);
        if (running && player?.role === 'student' && effectiveStatus(player) !== 'APPROVED') {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            "This player can't book any more, so the no-show can't be undone.",
          );
        }
        if (
          confirmedInSlot(venue.id, booking.start_time).some((b) => b.user_id === booking.user_id)
        ) {
          return apiError(
            409,
            'ALREADY_BOOKED_THIS_SLOT',
            'This player already has another spot at this time.',
          );
        }
        // Before or after the game: refused once the freed spot was taken and the slot is full
        // (one spot never holds two bookings).
        const spot = nextSpotNo(venue.id, booking.start_time, venue.capacity);
        if (spot === null) {
          return apiError(
            409,
            'SLOT_FULL',
            "That spot has been taken, so the no-show can't be undone.",
          );
        }
        booking.status = 'CONFIRMED';
        booking.spot_no = spot;
        booking.no_show_at = null;
        booking.no_show_by_name = null;
        logAudit({
          actor_id: user.id,
          actor_name: actor,
          action_type: 'BOOKING_NO_SHOW_UNDONE',
          target_type: 'booking',
          target_id: booking.id,
          summary: `${actor} undid the no-show for ${studentName} on ${where}.`,
          details: {
            before: { status: 'NO_SHOW' },
            after: { status: 'CONFIRMED', spot_no: spot },
            student_id: booking.user_id,
          },
        });
        break;
      }
      case 'CANCEL': {
        // Cleaned like a reject reason, then 5-500 characters the student can see (R1, H22).
        const reason =
          typeof body.reason === 'string' && !/\p{Cs}/u.test(body.reason)
            ? validCancelReason(body.reason)
            : null;
        if (reason === null) {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            `Write a reason of ${CANCEL_REASON_MIN_LENGTH} to ${CANCEL_REASON_MAX_LENGTH} characters; the student reads it in the cancellation email.`,
          );
        }
        if (booking.status !== 'CONFIRMED' || new Date(booking.end_time) <= now) {
          return apiError(
            400,
            'INVALID_OVERRIDE',
            "That booking can't be cancelled any more. Refresh to see the latest.",
          );
        }
        booking.status = 'CANCELLED_BY_ADMIN';
        booking.cancellation_reason = reason;
        logAudit({
          actor_id: user.id,
          actor_name: actor,
          action_type: 'BOOKING_CANCELLED_BY_STAFF',
          target_type: 'booking',
          target_id: booking.id,
          summary: `${actor} cancelled ${studentName}'s booking on ${where}`,
          details: {
            before: { status: 'CONFIRMED' },
            after: { status: 'CANCELLED_BY_ADMIN', cancellation_reason: reason },
            student_id: booking.user_id,
          },
        });
        // The real API also restores the quota and queues the admin-cancellation email.
        break;
      }
    }
    return HttpResponse.json(overrideResult(booking, venue), {
      headers: { 'Cache-Control': 'no-store' },
    });
  }),

  /* ── ID checks (owner: verifications page · AD03, AM04, AM05, AM06) ───────────────────── */
  /**
   * [ID approvers] Students by status / search / expiring soon, paginated like the real API
   * (`{ items, total, page, page_size, waiting_count, oldest_waiting_since }`).
   * PENDING = the waiting queue (onboarding finished), oldest first.
   */
  http.get(api('/admin/users'), ({ request }) => {
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') ?? 'PENDING') as StudentListStatus;
    const rawQ = url.searchParams.get('q');
    const q = rawQ?.trim().toLowerCase();
    const withinRaw = url.searchParams.get('expiring_within_days');
    const within = withinRaw === null ? null : Number(withinRaw);
    const page = Number(url.searchParams.get('page') ?? 1);
    const pageSize = Number(url.searchParams.get('page_size') ?? 25);
    const today = mockToday();

    // Same 422s as the real API (api-design.md "ID Checks").
    if (!LIST_STATUSES.includes(status)) return invalid('Unknown status.');
    if (within !== null) {
      if (!Number.isInteger(within) || within < 1 || within > 365) {
        return invalid('expiring_within_days must be 1-365.');
      }
      if (status !== 'APPROVED') {
        return invalid('expiring_within_days only works with status=APPROVED.');
      }
    }
    if (q !== undefined && (q.length < 2 || q.length > 100)) {
      return invalid('Search needs 2 to 100 characters.');
    }
    if (!Number.isInteger(page) || page < 1) return invalid('page must be 1 or more.');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      return invalid('page_size must be 1-100.');
    }

    let rows = db.users.filter((u) => u.role === 'student');
    if (status === 'PENDING') rows = rows.filter(isWaiting);
    else if (status !== 'ALL') rows = rows.filter((u) => effectiveStatus(u, today) === status);
    if (within !== null) {
      const limit = addDays(today, within);
      rows = rows.filter(
        (u) => u.verified_until !== null && u.verified_until >= today && u.verified_until <= limit,
      );
    }
    if (q) {
      rows = rows.filter(
        (u) => (u.full_name ?? '').toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
      );
    }
    const byName = (a: DbUser, b: DbUser) => (a.full_name ?? '').localeCompare(b.full_name ?? '');
    rows.sort((a, b) => {
      switch (status) {
        case 'PENDING':
          return ts(a.id_card_uploaded_at!) - ts(b.id_card_uploaded_at!);
        case 'APPROVED':
        case 'EXPIRED':
          return (a.verified_until ?? '').localeCompare(b.verified_until ?? '') || byName(a, b);
        case 'REVOKED':
          return ts(b.rejected_at ?? '1970-01-01') - ts(a.rejected_at ?? '1970-01-01');
        default:
          return byName(a, b);
      }
    });

    const waiting = db.users.filter(isWaiting);
    const oldest = waiting.map((u) => u.id_card_uploaded_at!).sort((a, b) => ts(a) - ts(b))[0];
    const body: AdminStudentList = {
      ...paginate(rows.map(toAdminStudent), page, pageSize),
      waiting_count: waiting.length,
      oldest_waiting_since: oldest ? toIstIso(oldest) : null,
    };
    return HttpResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [ID approvers] One student's ID check record (deep links, refresh after an action). */
  http.get(api('/admin/users/:id'), ({ params }) => {
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const student = findStudent(params.id);
    if (!student) return notAStudent();
    return HttpResponse.json(toAdminStudent(student), { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [ID approvers] Front/back ID card image (an SVG placeholder in the mock). */
  http.get(api('/admin/users/:id/id-card/:side'), ({ params }) => {
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const student = findStudent(params.id);
    const side = String(params.side);
    if (!student?.id_card_uploaded_at || (side !== 'front' && side !== 'back')) {
      return apiError(404, 'NOT_FOUND', 'No ID card photo for this student.');
    }
    return new HttpResponse(idCardSvg(student, side), {
      headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' },
    });
  }),

  /**
   * [ID approvers] Approve several students at once (#41): 1-100 students, each once, each with
   * the required `expected_id_card_uploaded_at` (else 422). Partial success is a normal 200.
   */
  http.post(api('/admin/users/bulk-approve'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const body = await readJson<Partial<BulkApproveInput>>(request);
    if (!Array.isArray(body.students) || body.students.length === 0) {
      return invalid('Pick at least one student.');
    }
    if (body.students.length > 100) return invalid('Approve at most 100 students at once.');
    // As the API's request model: every entry is an object with a string user_id.
    if (
      body.students.some(
        (s: unknown) =>
          typeof s !== 'object' ||
          s === null ||
          typeof (s as { user_id?: unknown }).user_id !== 'string',
      )
    ) {
      return invalid('Pick at least one student.');
    }
    if (new Set(body.students.map((s) => s.user_id)).size !== body.students.length) {
      return invalid('List each student only once.');
    }
    if (body.students.some((s) => !isAwareDateTime(s.expected_id_card_uploaded_at))) {
      return invalid('Send the upload time of the photos you looked at for each student.');
    }
    const override = body.verified_until ?? null;
    const outOfRange = override === null ? null : expiryOutOfRange(override);
    if (outOfRange) return outOfRange;
    // ADR-012: everyone gets approval date + verification_validity_months unless overridden.
    const until = override ?? proposedVerifiedUntil().date;
    const source = override === null ? 'validity_months' : 'manual';
    const result: BulkApproveResult = { approved: [], skipped: [], approved_count: 0 };
    // Each student is checked on their own, in request order: one never blocks the others.
    for (const { user_id: id, expected_id_card_uploaded_at: seen } of body.students) {
      const student = findStudent(id);
      if (!student) {
        result.skipped.push({ id, reason: 'NOT_FOUND' });
        continue;
      }
      // Already approved, rejected or expired: REVOKED / EXPIRED are approved one at a time.
      if (effectiveStatus(student) !== 'PENDING') {
        result.skipped.push({ id, reason: 'NOT_PENDING' });
        continue;
      }
      if (photosChanged(student, seen)) {
        result.skipped.push({ id, reason: 'PHOTOS_CHANGED' });
        continue;
      }
      // No current acceptance of the terms (#150) is skipped like missing details.
      if (!student.onboarding_complete || !acceptedCurrentTerms(student)) {
        result.skipped.push({ id, reason: 'INCOMPLETE' });
        continue;
      }
      approveStudent(student, until, user);
      result.approved.push({
        id: student.id,
        full_name: student.full_name,
        verified_until: until,
        source,
      });
    }
    result.approved_count = result.approved.length;
    return HttpResponse.json(result);
  }),

  /**
   * [ID approvers] APPROVED (optional verified_until), or REVOKED. REVOKED on a waiting student is
   * the reject flow of #40 (`reason_code`, `reason`; the default message when `reason` is left out);
   * REVOKED on an approved or expired student is "stop access" (#42), which always needs `reason`
   * (R1). `allow_reupload` (H16): a JSON boolean, default true for a rejection and false for
   * stopping access. `expected_status` mismatch -> 409 INVALID_STATUS_TRANSITION.
   */
  http.patch(api('/admin/users/:id/status'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const student = findStudent(params.id);
    if (!student) return notAStudent();
    const body = await readJson<{
      status?: string;
      verified_until?: string | null;
      reason_code?: RejectionCode | null;
      reason?: string | null;
      expected_status?: VerificationStatus | null;
      expected_id_card_uploaded_at?: string | null;
      allow_reupload?: unknown;
    }>(request);

    // A stale click is 409, always against the effective status (an approval past
    // verified_until reads EXPIRED).
    const current = effectiveStatus(student);
    const stale = () =>
      apiError(
        409,
        'INVALID_STATUS_TRANSITION',
        'Someone else already decided on this student. The list has been refreshed.',
      );
    if (body.expected_status && body.expected_status !== current) return stale();

    if (body.status === 'APPROVED') {
      // ApproveStudentRequest forbids unknown fields (extra="forbid").
      if (body.allow_reupload !== undefined) return invalid('Unknown field: allow_reupload.');
      if (current === 'APPROVED') return stale();
      if (photosChanged(student, body.expected_id_card_uploaded_at)) {
        return apiError(
          409,
          'ID_PHOTOS_CHANGED',
          'This student has sent new photos since you opened them. Please look again.',
        );
      }
      if (!student.onboarding_complete) {
        return apiError(400, 'INVALID_ONBOARDING', "This student hasn't sent ID photos yet.");
      }
      // R6: approving an EXPIRED student is a renewal at the desk — it never waits for the terms
      // and leaves the student owing a fresh acceptance; other approvals need the current one.
      const deskRenewal = current === 'EXPIRED';
      if (!deskRenewal && !acceptedCurrentTerms(student)) {
        return apiError(400, 'INVALID_ONBOARDING', TERMS_NOT_ACCEPTED_MESSAGE);
      }
      // backend resolve_verified_until (#148): a picked date must be today .. today + 60 months;
      // without one, the approval stores today + verification_validity_months.
      const picked = body.verified_until ?? null;
      const outOfRange = picked === null ? null : expiryOutOfRange(picked);
      if (outOfRange) return outOfRange;
      const until = picked ?? proposedVerifiedUntil().date;
      approveStudent(student, until, user);
      if (deskRenewal) useUpTerms(student);
      return HttpResponse.json(toAdminStudent(student));
    }

    if (body.status === 'REVOKED') {
      // `reason` is cleaned (control characters out, trimmed) and must be 5-300 visible
      // characters; R1 (14 Dec 2026): compulsory for every code, rejection and stop access alike.
      const code: RejectionCode = body.reason_code ?? 'OTHER';
      const cleaned = typeof body.reason === 'string' ? cleanReason(body.reason) : null;
      if (cleaned === null) return invalid('Write the message the student will see.');
      if (visibleLength(cleaned) < 5 || [...cleaned].length > 300) {
        return invalid('Write a message of 5 to 300 characters.');
      }
      // Strict boolean, as the API's Field(strict=True): "false", 0 or 1 are 422.
      const allow = body.allow_reupload;
      if (allow !== undefined && allow !== null && typeof allow !== 'boolean') {
        return invalid('allow_reupload must be true, false or null.');
      }
      if (current === 'REVOKED') return stale();
      // Decision of 13 Dec 2026: like approve, reject needs a student who has sent everything.
      if (current === 'PENDING' && !student.onboarding_complete) {
        return apiError(
          400,
          'INVALID_ONBOARDING',
          "This student hasn't sent their details and photos yet.",
        );
      }
      const reason = cleaned;
      const wasPending = current === 'PENDING';
      const before = { verification_status: current };
      student.verification_status = 'REVOKED';
      student.rejection_reason = reason;
      student.rejection_code = code;
      student.rejected_at = toIstIso(mockNow());
      student.rejected_by_name = actorName(user);
      const allowReupload = typeof allow === 'boolean' ? allow : wasPending;
      student.allow_reupload = allowReupload;
      const now = mockNow().getTime();
      // Bookings that haven't ended (incl. one in progress) are cancelled with a reason naming the
      // revocation; the real API queues the revocation email and the cancellation emails.
      const cancelled = wasPending
        ? 0
        : cancelStudentBookings(
            student.id,
            (b) => ts(b.end_time) > now,
            OFFICE_CANCEL_REASON.accessRevoked,
          );
      logAudit({
        actor_id: user.id,
        actor_name: actorName(user),
        action_type: wasPending ? 'ID_REJECTED' : 'ACCESS_REVOKED',
        target_type: 'user',
        target_id: student.id,
        summary: wasPending
          ? `${actorName(user)} rejected ${student.full_name}'s ID photos.`
          : `${actorName(user)} revoked ${student.full_name}'s access.`,
        details: {
          reason_code: code,
          reason,
          allow_reupload: allowReupload,
          before,
          after: { verification_status: 'REVOKED' },
          cancelled_bookings: cancelled,
        },
      });
      // The real API also queues the revocation email with the reason (business rule 7).
      return HttpResponse.json(toAdminStudent(student));
    }

    return invalid('Status must be APPROVED or REVOKED.');
  }),

  /**
   * [ID approvers] Correct programme / years and/or set, extend or shorten verified_until (#42),
   * with the API's checks in the API's order: at least one field (422); the programme and both
   * years together as at onboarding (400 INVALID_ONBOARDING; the admission year stands in for a
   * graduation year never given); a date from today to 60 months ahead (400
   * VERIFICATION_EXPIRY_REQUIRED), only for APPROVED / EXPIRED students (409), and an EXPIRED one
   * needs both photos (400). Correcting a year never moves verified_until (ADR-012); an earlier
   * date cancels the bookings after it as VERIFICATION_EXPIRED.
   */
  http.patch(api('/admin/users/:id/verification'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('review_ids');
    if (user instanceof Response) return user;
    const student = findStudent(params.id);
    if (!student) return notAStudent();
    const body = await readJson<Record<string, unknown>>(request);
    const today = mockToday();
    const thisYear = Number(today.slice(0, 4));
    const allowed = new Set(['program_id', 'admission_year', 'graduation_year', 'verified_until']);
    if (
      typeof body !== 'object' ||
      body === null ||
      Object.keys(body).some((k) => !allowed.has(k))
    ) {
      return invalid('Send a programme, a year or an expiry date.');
    }
    const whole = (v: unknown) => v === undefined || v === null || Number.isInteger(v);
    if (
      !whole(body.program_id) ||
      !whole(body.admission_year) ||
      !whole(body.graduation_year) ||
      typeof body.program_id === 'boolean'
    ) {
      return invalid('Years and the programme are whole numbers.');
    }
    if (body.verified_until !== undefined && body.verified_until !== null) {
      if (!isRealDate(body.verified_until)) return invalid('Use a YYYY-MM-DD date.');
    }
    const given = (v: unknown): v is number => typeof v === 'number';
    const programId = given(body.program_id) ? body.program_id : null;
    const admission = given(body.admission_year) ? body.admission_year : null;
    const graduation = given(body.graduation_year) ? body.graduation_year : null;
    const until = typeof body.verified_until === 'string' ? body.verified_until : null;
    if (programId === null && admission === null && graduation === null && until === null) {
      return invalid('Send a programme, a year or an expiry date.');
    }
    const current = effectiveStatus(student);
    const before = {
      program_id: student.program_id,
      admission_year: student.admission_year,
      graduation_year: student.graduation_year,
      verified_until: student.verified_until,
      verification_status: student.verification_status,
    };

    let newProgram = student.program_id;
    let newYear = student.admission_year;
    let newGraduation = student.graduation_year;
    if (programId !== null || admission !== null || graduation !== null) {
      newProgram = programId ?? student.program_id;
      newYear = admission ?? student.admission_year;
      newGraduation = graduation ?? student.graduation_year;
      // validate_onboarding_details: programme, admission year, graduation year, in that order.
      const program = db.programs.find((p) => p.id === newProgram && p.is_active);
      if (!program)
        return apiError(400, 'INVALID_ONBOARDING', 'Choose your programme from the list.');
      if (newYear === null || newYear > thisYear || newYear < thisYear - ADMISSION_YEAR_LOOKBACK) {
        return apiError(400, 'INVALID_ONBOARDING', 'Choose the year you joined AU.');
      }
      const checked = newGraduation ?? newYear;
      if (checked < newYear || checked > thisYear + GRADUATION_YEAR_LOOKAHEAD) {
        return apiError(
          400,
          'INVALID_ONBOARDING',
          `Pick your graduation year: from your enrolment year to ${thisYear + GRADUATION_YEAR_LOOKAHEAD}.`,
        );
      }
    }
    let newStatus = student.verification_status;
    if (until !== null) {
      const outOfRange = expiryOutOfRange(until);
      if (outOfRange) return outOfRange;
      if (current !== 'APPROVED' && current !== 'EXPIRED') {
        return apiError(
          409,
          'INVALID_STATUS_TRANSITION',
          "This student's status has just changed. Please refresh.",
        );
      }
      if (current === 'EXPIRED') {
        if (!student.onboarding_complete) {
          return apiError(
            400,
            'INVALID_ONBOARDING',
            "This student hasn't sent their details and photos yet.",
          );
        }
        newStatus = 'APPROVED';
      }
    }
    // R6: "Extend access" on an EXPIRED student is a renewal at the desk.
    if (until !== null && current === 'EXPIRED') useUpTerms(student);

    student.program_id = newProgram;
    student.admission_year = newYear;
    student.graduation_year = newGraduation;
    const oldUntil = student.verified_until;
    if (until !== null) {
      student.verified_until = until;
      student.verification_status = newStatus;
      // Shortening verified_until cancels bookings dated after it (booking-engine.md §5).
      if (oldUntil !== null && until < oldUntil) {
        cancelStudentBookings(
          student.id,
          (b) => b.booking_date > until,
          OFFICE_CANCEL_REASON.verificationExpired,
        );
      }
    }

    const after = {
      program_id: student.program_id,
      admission_year: student.admission_year,
      graduation_year: student.graduation_year,
      verified_until: student.verified_until,
      verification_status: student.verification_status,
    };
    const changed = (Object.keys(before) as (keyof typeof before)[]).filter(
      (k) => before[k] !== after[k],
    );
    if (changed.length > 0) {
      logAudit({
        actor_id: user.id,
        actor_name: actorName(user),
        action_type: 'VERIFICATION_UPDATED',
        target_type: 'user',
        target_id: student.id,
        summary: `${actorName(user)} updated ${student.full_name}'s ID check details.`,
        details: {
          before: Object.fromEntries(changed.map((k) => [k, before[k]])),
          after: Object.fromEntries(changed.map((k) => [k, after[k]])),
        },
      });
    }
    return HttpResponse.json(toAdminStudent(student));
  }),

  /** [SA] Delete a student's ID photos on request: they must send new photos before booking. */
  http.delete(api('/admin/users/:id/id-card'), ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('delete_id_photos');
    if (user instanceof Response) return user;
    const student = findStudent(params.id);
    if (!student?.id_card_uploaded_at) return apiError(404, 'NOT_FOUND', 'No ID photos stored.');
    const status = effectiveStatus(student);
    const before = {
      verification_status: status,
      verified_until: student.verified_until,
    };
    // Both cases: the photos, the upload time and the consent go; without photos the student is
    // back on /onboarding (never in the waiting queue).
    student.id_card_uploaded_at = null;
    student.id_card_consent_at = null;
    student.onboarding_complete = false;
    delete student.id_card_photos;
    student.is_resubmission = false;
    let cancelled = 0;
    if (status === 'APPROVED' || status === 'PENDING') {
      // api-design.md: reset to PENDING and clear the end date; an APPROVED student loses access
      // at once, so their bookings that haven't ended are cancelled (and emailed, in the real API).
      student.verification_status = 'PENDING';
      student.verified_until = null;
      const now = mockNow().getTime();
      cancelled = cancelStudentBookings(
        student.id,
        (b) => ts(b.end_time) > now,
        OFFICE_CANCEL_REASON.idPhotosDeleted,
      );
    } else {
      // REVOKED / EXPIRED: keep the status and verified_until; they already cannot book.
      student.verification_status = status;
    }
    logAudit({
      actor_id: user.id,
      actor_name: actorName(user),
      action_type: 'ID_PHOTOS_DELETED',
      target_type: 'user',
      target_id: student.id,
      summary: `${actorName(user)} deleted ${student.full_name}'s ID photos on request.`,
      details: {
        before,
        after: {
          verification_status: student.verification_status,
          verified_until: student.verified_until,
        },
        cancelled_bookings: cancelled,
      },
    });
    return new HttpResponse(null, { status: 204 });
  }),

  /* ── History & export (owner: history page · AD09) ──────────────────────────────────────
   * TODO GET /admin/bookings/history?...&format=json|csv|xlsx                      (view_history)
   *        json → HistoryPage via paginate(); csv → text/csv + Content-Disposition: attachment.
   * TODO GET /admin/analytics?from_date=&to_date=                                (view_dashboard)
   */
];
