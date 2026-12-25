/**
 * Student booking: sports, slots (per-user state), quota, create/cancel booking, my bookings.
 * Owner: booking + my-bookings pages. Mirrors api-design.md "Student Booking" and
 * booking-engine.md §1–2, incl. the 3-minute self-cancel grace while now < end_time (Rule 6).
 */
import { http, HttpResponse } from 'msw';
import { isStaffRole, MAX_COMPANIONS, type CreateBookingInput } from '@/lib/api/types';
import { cleanReason } from '@/features/verifications/verificationModel';
import { addDays, toIstDateString } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, logAudit, newId, type DbBooking, type DbUser } from '../db';
import { getSimulateRace, setSimulateRace } from '../personas';
import {
  blockFor,
  bookableSport,
  buildQuota,
  canBook,
  buildSlotGrid,
  cancelWindow,
  confirmedInSlot,
  effectiveStatus,
  findSport,
  findVenue,
  isLimitReached,
  slotIsOver,
  slotWindows,
  privacyCurrent,
  termsCurrent,
  toBooking,
  toIstIso,
} from '../rules';
import {
  api,
  apiError,
  checkCsrf,
  currentUser,
  validationError,
  type ValidationIssue,
  requireUser,
} from '../utils';

export const bookingHandlers = [
  /** Active sports with their active venues (incl. capacity). */
  http.get(api('/sports'), () => {
    const user = requireUser();
    if (user instanceof Response) return user;
    return HttpResponse.json(
      db.sports
        .filter((s) => s.is_active)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(bookableSport),
    );
  }),

  /** Slot grid with the state of each court for the current user (one booking = whole court). */
  http.get(api('/slots'), ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    // FastAPI validates the query first (422), then the sport (404), then the window (400).
    const rawSport = url.searchParams.get('sport_id');
    const rawDate = url.searchParams.get('date');
    const issues: ValidationIssue[] = [];
    const sportId = rawSport === null ? null : int32(rawSport);
    if (sportId === null) {
      issues.push({
        loc: ['query', 'sport_id'],
        msg: rawSport === null ? 'Field required' : 'Input should be a valid integer',
        type: rawSport === null ? 'missing' : 'int_parsing',
      });
    }
    if (rawDate !== null && !isIsoDate(rawDate)) {
      issues.push({
        loc: ['query', 'date'],
        msg: 'Input should be a valid date',
        type: 'date_from_datetime_parsing',
      });
    }
    if (issues.length || sportId === null) return validationError(issues);
    const date = rawDate ?? mockToday();
    const grid = buildSlotGrid(currentUser(), sportId, date);
    if (!grid) return apiError(404, 'NOT_FOUND', "We couldn't find that sport.");
    if (!inBookingWindow(date)) {
      return apiError(
        400,
        'INVALID_WINDOW',
        `You can only view slots from today up to ${db.settings.advance_booking_days} day(s) ahead.`,
      );
    }
    return HttpResponse.json(grid);
  }),

  /**
   * The free count of every active sport for one day, for the sport tiles (one request instead of
   * one `GET /slots` per sport): the `open`, `last` and `limit` cells of each sport's grid, by name.
   * The date is strict `YYYY-MM-DD` (422) inside the booking window (400).
   */
  http.get(api('/slots/summary'), ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    const raw = new URL(request.url).searchParams.get('date');
    if (raw !== null && !isIsoDate(raw)) {
      return validationError([
        { loc: ['query', 'date'], msg: 'Input should be a valid date', type: 'date_parsing' },
      ]);
    }
    const date = raw ?? mockToday();
    if (!inBookingWindow(date)) {
      return apiError(
        400,
        'INVALID_WINDOW',
        `You can only view slots from today up to ${db.settings.advance_booking_days} day(s) ahead.`,
      );
    }
    const free = new Set(['open', 'last', 'limit']);
    const sports = db.sports
      .filter((s) => s.is_active)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sport) => ({
        sport_id: sport.id,
        free_slots: (buildSlotGrid(currentUser(), sport.id, date)?.venues ?? [])
          .flatMap((court) => court.slots)
          .filter((slot) => free.has(slot.state)).length,
      }));
    return HttpResponse.json({
      date,
      server_time: toIstIso(new Date(Math.floor(mockNow().getTime() / 1000) * 1000)),
      sports,
    });
  }),

  /**
   * Any signed-in user, like the real endpoint (#53): staff get their own usage too (ADR-017, the
   * same per-person quota). The date is strict `YYYY-MM-DD` (422) inside `[today, today + advance_booking_days]` (400).
   */
  http.get(api('/me/quota/today'), ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    const raw = new URL(request.url).searchParams.get('date');
    if (raw !== null && !isIsoDate(raw)) {
      return validationError([
        {
          loc: ['query', 'date'],
          msg: 'Value error, Use a date in the form YYYY-MM-DD.',
          type: 'value_error',
        },
      ]);
    }
    const date = raw ?? mockToday();
    if (!inBookingWindow(date)) {
      return apiError(
        400,
        'INVALID_WINDOW',
        `You can only check your bookings from today up to ${db.settings.advance_booking_days} day(s) ahead.`,
      );
    }
    return HttpResponse.json(buildQuota(user, date));
  }),

  /**
   * Book the whole court, with the checks of the real `book_spot` (#169) in the same order: body
   * (422) → window shape (400) → court exists (404) → verified student, date within verified_until
   * (403; staff with an @ahduni.edu.in account skip the ID check, a personal-account Super admin
   * gets 403 FORBIDDEN_ROLE, ADR-017) → terms accepted (403 TERMS_NOT_ACCEPTED) → court and sport open, no block (409 SLOT_UNAVAILABLE, `details.block_reason` for a block) →
   * booking window, exact slot, not over (400 INVALID_WINDOW) → not already in the slot → quota →
   * capacity (409 SLOT_FULL).
   */
  http.post(api('/bookings'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireUser();
    if (user instanceof Response) return user;
    const input = parseBookingBody(await request.json().catch(() => undefined));
    if (input instanceof Response) return input;
    if (Date.parse(input.start_time) >= Date.parse(input.end_time)) {
      return apiError(400, 'INVALID_WINDOW', NOT_A_SLOT_MESSAGE);
    }
    // booking_date is derived server-side from start_time in IST (api-design.md).
    const date = toIstDateString(input.start_time);
    const venue = findVenue(input.venue_id);
    if (!venue) return apiError(404, 'NOT_FOUND', "We couldn't find that court.");
    const sport = findSport(venue.sport_id)!;
    const refused = isStaffRole(user.role)
      ? staffBookingRefusal(user)
      : studentBookingRefusal(user, date);
    if (refused) return refused;
    // The student has accepted the current version of the rules (`terms_current`): normally before
    // their photos, and again when the Super admin publishes new rules (ADR-014).
    if (!termsCurrent(user) || !privacyCurrent(user)) {
      return apiError(
        403,
        'TERMS_NOT_ACCEPTED',
        'Please accept the current terms and conditions before you book.',
      );
    }
    if (!sport.is_active || !venue.is_active) {
      return apiError(409, 'SLOT_UNAVAILABLE', "That court isn't available right now.");
    }
    const block = blockFor(venue.id, input.start_time, input.end_time);
    if (block) {
      return apiError(409, 'SLOT_UNAVAILABLE', `That slot is closed: ${block.reason}.`, {
        block_reason: block.reason,
      });
    }
    if (!inBookingWindow(date)) {
      return apiError(
        400,
        'INVALID_WINDOW',
        `You can only book from today up to ${db.settings.advance_booking_days} day(s) ahead.`,
      );
    }
    const window = slotWindows(date, sport).find(
      (w) =>
        Date.parse(w.start) === Date.parse(input.start_time) &&
        Date.parse(w.end) === Date.parse(input.end_time),
    );
    if (!window) return apiError(400, 'INVALID_WINDOW', NOT_A_SLOT_MESSAGE);
    if (slotIsOver(mockNow(), window.end, db.settings.walk_in_cutoff_mins)) {
      return apiError(400, 'INVALID_WINDOW', 'That slot is over, or too close to its end to book.');
    }
    const confirmed = confirmedInSlot(venue.id, window.start);
    if (confirmed.some((b) => b.user_id === user.id)) {
      return apiError(409, 'ALREADY_BOOKED_THIS_SLOT', 'You already booked a court at this time.');
    }
    if (isLimitReached(user, venue.id, date)) {
      return apiError(409, 'QUOTA_EXCEEDED', "You've used all your bookings for today.");
    }

    // Dev toggle: someone else books the court just before you (screen S08).
    if (getSimulateRace() && confirmed.length === 0) {
      setSimulateRace(false);
      const other = db.users.find(
        (u) =>
          u.role === 'student' &&
          u.verification_status === 'APPROVED' &&
          u.id !== user.id &&
          !confirmed.some((b) => b.user_id === u.id),
      )!;
      db.bookings.push(newBooking(other.id, venue.id, sport.id, date, window));
      return apiError(409, 'SLOT_FULL', 'Sorry, someone just booked that court.');
    }

    if (confirmed.length > 0) {
      return apiError(409, 'SLOT_FULL', 'Sorry, someone just booked that court.');
    }
    const booking = newBooking(user.id, venue.id, sport.id, date, window, input.companions);
    db.bookings.push(booking);
    if (isStaffRole(user.role)) auditStaffSelfBooking(user, booking, 'created');
    return HttpResponse.json(toBooking(booking), { status: 201 });
  }),

  /**
   * Any signed-in user, like the real endpoint (#53): only the caller's own bookings, staff
   * included (ADR-017). `past_limit` is an
   * integer 1-200 (default 50), else 422. `server_time` is the server's IST clock.
   */
  http.get(api('/me/bookings'), ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    const rawLimit = new URL(request.url).searchParams.get('past_limit');
    const pastLimit = rawLimit === null ? 50 : int32(rawLimit);
    if (pastLimit === null || pastLimit < 1 || pastLimit > 200) {
      return validationError([
        {
          loc: ['query', 'past_limit'],
          msg: 'Input should be a valid integer between 1 and 200',
          type: 'int_parsing',
        },
      ]);
    }
    const now = mockNow().getTime();
    const mine = db.bookings
      .filter((b) => b.user_id === user.id)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const upcoming = mine.filter((b) => b.status === 'CONFIRMED' && Date.parse(b.end_time) > now);
    const past = mine
      .filter((b) => !upcoming.includes(b))
      .reverse()
      .slice(0, pastLimit);
    return HttpResponse.json({
      upcoming: upcoming.map(toBooking),
      past: past.map(toBooking),
      server_time: toIstIso(mockNow()),
    });
  }),

  /**
   * Self-cancel (rules.cancelWindow): while now < start and start − now >= cutoff (cutoff 0 = any
   * time strictly before the start), or within 3 minutes of created_at while now < end_time.
   * Checks in the order of the real `cancel_own_booking` (#52): body (422) → self-cancel off (403
   * FEATURE_DISABLED, before the booking is looked up) → own booking (404) → one the student
   * already cancelled themselves is the same 200 again, with nothing changed or audited (a retry
   * after a lost response, a double tap, another tab; idempotent, 23 Dec 2026) → one cancelled by
   * staff or a block (409 BOOKING_ALREADY_CANCELLED) → the window (400 CANCELLATION_WINDOW_CLOSED).
   */
  http.post(api('/bookings/:id/cancel'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    // Students and staff alike, own bookings only (ADR-017).
    const user = requireUser();
    if (user instanceof Response) return user;
    const text = await request.text();
    const reason = parseCancelBody(text ? safeJson(text) : null);
    if (reason instanceof Response) return reason;
    if (!db.settings.enable_self_cancellation) {
      return apiError(403, 'FEATURE_DISABLED', 'Cancelling your own spot is turned off right now.');
    }
    const booking = db.bookings.find((b) => b.id === params.id && b.user_id === user.id);
    if (!booking) return apiError(404, 'NOT_FOUND', "We couldn't find that booking.");
    if (booking.status === 'CANCELLED_BY_USER') return HttpResponse.json(toBooking(booking));
    if (booking.status !== 'CONFIRMED') {
      return apiError(409, 'BOOKING_ALREADY_CANCELLED', 'This booking is already cancelled.');
    }
    if (!cancelWindow(booking).canCancel) {
      return apiError(400, 'CANCELLATION_WINDOW_CLOSED', "This spot can't be cancelled any more.");
    }
    booking.status = 'CANCELLED_BY_USER';
    booking.cancellation_reason = reason;
    booking.cancelled_at = mockNow().toISOString();
    if (isStaffRole(user.role)) auditStaffSelfBooking(user, booking, 'cancelled');
    return HttpResponse.json(toBooking(booking));
  }),
];

/** The message the API gives a personal-account Super admin who tries to book (ADR-017). */
export const PERSONAL_ACCOUNT_BOOKING_MESSAGE =
  'Please sign in with your @ahduni.edu.in account to book courts.';

/** Staff book for themselves without an ID check, but only with an AU account (ADR-017). */
function staffBookingRefusal(user: DbUser): Response | null {
  return canBook(user) ? null : apiError(403, 'FORBIDDEN_ROLE', PERSONAL_ACCOUNT_BOOKING_MESSAGE);
}

/** The student's ID check, and the date within `verified_until`. */
function studentBookingRefusal(user: DbUser, date: string): Response | null {
  const status = effectiveStatus(user);
  if (status === 'EXPIRED') {
    return apiError(403, 'ACCOUNT_UNVERIFIED', 'Your access has ended. Please re-check your ID.');
  }
  if (status !== 'APPROVED' || !user.onboarding_complete) {
    return apiError(403, 'ACCOUNT_UNVERIFIED', "Your ID check isn't approved yet.");
  }
  if (!user.verified_until || date > user.verified_until) {
    return apiError(
      403,
      'ACCOUNT_UNVERIFIED',
      "Your access ends before then, so you can't book it.",
    );
  }
  return null;
}

/**
 * A staff member's own booking or self-cancellation is a staff action: one Activity log row
 * (`BOOKING_STAFF_SELF_CREATED` / `BOOKING_STAFF_SELF_CANCELLED`, ADR-017), as the API writes it.
 */
function auditStaffSelfBooking(user: DbUser, booking: DbBooking, what: 'created' | 'cancelled') {
  const venue = findVenue(booking.venue_id);
  const sport = findSport(booking.sport_id);
  const name = user.full_name ?? user.email;
  const where = `${sport?.name ?? 'a sport'} ${venue?.name ?? 'court'}`;
  logAudit({
    actor_id: user.id,
    actor_name: name,
    actor_email: user.email,
    actor_role: user.role,
    action_type: what === 'created' ? 'BOOKING_STAFF_SELF_CREATED' : 'BOOKING_STAFF_SELF_CANCELLED',
    target_type: 'booking',
    target_id: booking.id,
    target_label: where,
    details:
      what === 'created'
        ? { after: { status: 'CONFIRMED', spot_no: booking.spot_no } }
        : { before: { status: 'CONFIRMED' }, after: { status: 'CANCELLED_BY_USER' } },
    summary:
      what === 'created'
        ? `${name} booked ${where} for themselves`
        : `${name} cancelled their own booking of ${where}`,
  });
}

/** Rule 1: `[today, today + advance_booking_days]` (IST). */
function inBookingWindow(date: string): boolean {
  const today = mockToday();
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date >= today &&
    date <= addDays(today, db.settings.advance_booking_days)
  );
}

function newBooking(
  userId: string,
  venueId: number,
  sportId: number,
  date: string,
  window: { start: string; end: string },
  companions = 0,
): DbBooking {
  return {
    id: newId('b'),
    user_id: userId,
    venue_id: venueId,
    sport_id: sportId,
    booking_date: date,
    start_time: window.start,
    end_time: window.end,
    status: 'CONFIRMED',
    cancellation_reason: null,
    spot_no: 1,
    player_count: 1 + companions,
    created_at: mockNow().toISOString(),
  };
}

const NOT_A_SLOT_MESSAGE = "That isn't a bookable time. Please pick a slot from the list.";

/** A PostgreSQL INTEGER written as plain digits (FastAPI's `int` query parameter), else null. */
function int32(raw: string): number | null {
  if (!/^[+-]?\d+$/.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= -(2 ** 31) && value <= 2 ** 31 - 1 ? value : null;
}

/** `YYYY-MM-DD` that is a real calendar day. */
function isIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const day = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(raw);
}

/** ISO 8601 date-time with a UTC offset (`AwareDatetime`); a naive one is refused. */
const AWARE_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * `BookingCreate` (#169): exactly `{ venue_id: int, start_time, end_time }` with offsets, extra
 * keys forbidden. Anything else is the API's `422 VALIDATION_ERROR`.
 */
const INVALID_JSON = Symbol('invalid JSON');

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID_JSON;
  }
}

/** `CANCEL_REASON_MAX_LENGTH` of the real `BookingCancel` (#52). */
const CANCEL_REASON_MAX_LENGTH = 200;

/**
 * The optional `{ reason }` of a self-cancel, as the real `BookingCancel` reads it: no body or
 * JSON null is no reason; no other key; the reason is text, cleaned like staff reasons
 * (`cleanReason`), at most 200 characters after cleaning, and null when nothing visible is left.
 */
function parseCancelBody(raw: unknown): string | null | Response {
  if (raw === null) return null;
  if (raw === INVALID_JSON) {
    return validationError([{ loc: ['body'], msg: 'JSON decode error', type: 'json_invalid' }]);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return validationError([
      { loc: ['body'], msg: 'Input should be a valid dictionary', type: 'model_attributes_type' },
    ]);
  }
  const body = raw as Record<string, unknown>;
  const issues: ValidationIssue[] = Object.keys(body)
    .filter((key) => key !== 'reason')
    .map((key) => ({
      loc: ['body', key],
      msg: 'Extra inputs are not permitted',
      type: 'extra_forbidden',
    }));
  const value = body.reason;
  let reason: string | null = null;
  if (typeof value === 'string') {
    reason = cleanReason(value);
    if ([...reason].length > CANCEL_REASON_MAX_LENGTH) {
      issues.push({
        loc: ['body', 'reason'],
        msg: `Value error, Write at most ${CANCEL_REASON_MAX_LENGTH} characters.`,
        type: 'value_error',
      });
    }
  } else if (value !== undefined && value !== null) {
    issues.push({
      loc: ['body', 'reason'],
      msg: 'Input should be a valid string',
      type: 'string_type',
    });
  }
  if (issues.length) return validationError(issues);
  return reason || null;
}

function parseBookingBody(raw: unknown): CreateBookingInput | Response {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return validationError([
      { loc: ['body'], msg: 'Input should be a valid dictionary', type: 'model_attributes_type' },
    ]);
  }
  const body = raw as Record<string, unknown>;
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!['venue_id', 'start_time', 'end_time', 'companions'].includes(key)) {
      issues.push({
        loc: ['body', key],
        msg: 'Extra inputs are not permitted',
        type: 'extra_forbidden',
      });
    }
  }
  const venue = body.venue_id;
  // An integer that fits venues.id (a PostgreSQL INTEGER), as #169's BookingCreate requires.
  const venueId =
    typeof venue === 'number' && Number.isInteger(venue)
      ? venue
      : typeof venue === 'string'
        ? int32(venue)
        : null;
  if (venueId === null) {
    issues.push({
      loc: ['body', 'venue_id'],
      msg: venue === undefined ? 'Field required' : 'Input should be a valid integer',
      type: venue === undefined ? 'missing' : 'int_parsing',
    });
  } else if (venueId < -(2 ** 31) || venueId > 2 ** 31 - 1) {
    issues.push({
      loc: ['body', 'venue_id'],
      msg: 'Input should be within the integer range',
      type: venueId < 0 ? 'greater_than_equal' : 'less_than_equal',
    });
  }
  for (const key of ['start_time', 'end_time'] as const) {
    const value = body[key];
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      issues.push({
        loc: ['body', key],
        msg: value === undefined ? 'Field required' : 'Input should be a valid datetime',
        type: value === undefined ? 'missing' : 'datetime_parsing',
      });
    } else if (!AWARE_DATETIME.test(value)) {
      issues.push({
        loc: ['body', key],
        msg: 'Input should have timezone info',
        type: 'timezone_aware',
      });
    }
  }
  const rawCompanions = body.companions;
  const companions =
    typeof rawCompanions === 'number' && Number.isInteger(rawCompanions) ? rawCompanions : null;
  if (companions === null) {
    issues.push({
      loc: ['body', 'companions'],
      msg: rawCompanions === undefined ? 'Field required' : 'Input should be a valid integer',
      type: rawCompanions === undefined ? 'missing' : 'int_type',
    });
  } else if (companions < 0 || companions > MAX_COMPANIONS) {
    issues.push({
      loc: ['body', 'companions'],
      msg:
        companions < 0
          ? 'Input should be >= 0'
          : `Input should be less than or equal to ${MAX_COMPANIONS}`,
      type: companions < 0 ? 'greater_than_equal' : 'less_than_equal',
    });
  }
  if (issues.length || venueId === null || companions === null) return validationError(issues);
  return {
    venue_id: venueId,
    start_time: body.start_time as string,
    end_time: body.end_time as string,
    companions,
  };
}
