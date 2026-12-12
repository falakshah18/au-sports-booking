/**
 * Student booking: sports, slots (per-user state), quota, create/cancel booking, my bookings.
 * Owner: booking + my-bookings pages. Mirrors api-design.md "Student Booking" and
 * booking-engine.md §1–2, incl. the 3-minute self-cancel grace while now < end_time (Rule 6).
 */
import { http, HttpResponse } from 'msw';
import type { CancelBookingInput, CreateBookingInput } from '@/lib/api/types';
import { addDays, minutesBetween, toIstDateString } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, newId, type DbBooking } from '../db';
import { getSimulateRace, setSimulateRace } from '../personas';
import {
  blockFor,
  bookableSport,
  buildQuota,
  buildSlotGrid,
  cancelWindow,
  confirmedInSlot,
  findSport,
  findVenue,
  isLimitReached,
  nextSpotNo,
  slotWindows,
  toBooking,
} from '../rules';
import {
  api,
  apiError,
  checkCsrf,
  currentUser,
  readJson,
  requireStudent,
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

  /** Slot grid with capacity, spots left and the state for the current user. */
  http.get(api('/slots'), ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const sportId = Number(url.searchParams.get('sport_id'));
    const date = url.searchParams.get('date') ?? mockToday();
    if (!inBookingWindow(date)) {
      return apiError(400, 'INVALID_WINDOW', 'That day is outside the booking window.');
    }
    const grid = buildSlotGrid(currentUser(), sportId, date);
    if (!grid) return apiError(404, 'NOT_FOUND', 'That sport was not found.');
    return HttpResponse.json(grid);
  }),

  http.get(api('/me/quota/today'), ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const date = new URL(request.url).searchParams.get('date') ?? mockToday();
    return HttpResponse.json(buildQuota(user, date));
  }),

  /**
   * Book ONE spot. Mirrors the booking transaction: verified & not expired → valid slot →
   * not past → no block → not already in the slot → quota → capacity (409 SLOT_FULL).
   */
  http.post(api('/bookings'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStudent();
    if (user instanceof Response) return user;
    if (user.verification_status !== 'APPROVED' || !user.onboarding_complete) {
      return apiError(
        403,
        'ACCOUNT_UNVERIFIED',
        'Your ID needs to be approved before you can book.',
      );
    }
    const input = await readJson<CreateBookingInput>(request);
    const venue = findVenue(Number(input.venue_id));
    if (!venue || !venue.is_active)
      return apiError(409, 'SLOT_UNAVAILABLE', 'This time is closed now.');
    const sport = findSport(venue.sport_id)!;
    // booking_date is derived server-side from start_time in IST (api-design.md).
    const date = toIstDateString(input.start_time ?? '');
    if (!inBookingWindow(date)) {
      return apiError(400, 'INVALID_WINDOW', 'That time can no longer be booked.');
    }
    if (user.verified_until && date > user.verified_until) {
      return apiError(403, 'ACCOUNT_UNVERIFIED', 'Your access has ended. Please re-check your ID.');
    }
    const window = slotWindows(date, sport).find(
      (w) =>
        Date.parse(w.start) === Date.parse(input.start_time) &&
        Date.parse(w.end) === Date.parse(input.end_time),
    );
    if (!window)
      return apiError(409, 'SLOT_UNAVAILABLE', 'That time is no longer a bookable slot.');
    if (minutesBetween(mockNow(), window.end) < db.settings.walk_in_cutoff_mins) {
      return apiError(400, 'INVALID_WINDOW', 'That time can no longer be booked.');
    }
    const block = blockFor(venue.id, window.start, window.end);
    if (block) {
      // #51 adds `details.block_reason` when an admin block closes the slot.
      return apiError(409, 'SLOT_UNAVAILABLE', 'This time is closed now.', {
        block_reason: block.reason,
      });
    }
    const confirmed = confirmedInSlot(venue.id, window.start);
    if (confirmed.some((b) => b.user_id === user.id)) {
      return apiError(409, 'ALREADY_BOOKED_THIS_SLOT', 'You already have a spot at this time.');
    }
    if (isLimitReached(user, venue.id, date)) {
      return apiError(409, 'QUOTA_EXCEEDED', "You've used all your bookings for today.");
    }

    // Dev toggle: someone else grabs the last spot just before you (screen S08).
    if (getSimulateRace() && venue.capacity - confirmed.length === 1) {
      setSimulateRace(false);
      const other = db.users.find(
        (u) =>
          u.role === 'student' &&
          u.verification_status === 'APPROVED' &&
          u.id !== user.id &&
          !confirmed.some((b) => b.user_id === u.id),
      )!;
      db.bookings.push(
        newBooking(
          other.id,
          venue.id,
          sport.id,
          date,
          window,
          nextSpotNo(venue.id, window.start, venue.capacity)!,
        ),
      );
      return apiError(409, 'SLOT_FULL', 'Sorry, that spot just went.');
    }

    const spot = nextSpotNo(venue.id, window.start, venue.capacity);
    if (spot === null) return apiError(409, 'SLOT_FULL', 'Sorry, that spot just went.');
    const booking = newBooking(user.id, venue.id, sport.id, date, window, spot);
    db.bookings.push(booking);
    return HttpResponse.json(toBooking(booking), { status: 201 });
  }),

  http.get(api('/me/bookings'), () => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const now = mockNow().getTime();
    const mine = db.bookings
      .filter((b) => b.user_id === user.id)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const upcoming = mine.filter((b) => b.status === 'CONFIRMED' && Date.parse(b.end_time) > now);
    const past = mine.filter((b) => !upcoming.includes(b)).reverse();
    return HttpResponse.json({
      upcoming: upcoming.map(toBooking),
      past: past.map(toBooking),
      // TODO(contract): server_time is not in api-design.md (lets the UI use the server clock).
      server_time: mockNow().toISOString(),
    });
  }),

  /**
   * Self-cancel (rules.cancelWindow): while now < start and start − now >= cutoff (cutoff 0 = any
   * time strictly before the start), or within 3 minutes of created_at while now < end_time.
   * A booking staff already cancelled / marked no-show → 400 CANCELLATION_WINDOW_CLOSED.
   */
  http.post(api('/bookings/:id/cancel'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStudent();
    if (user instanceof Response) return user;
    const booking = db.bookings.find((b) => b.id === params.id && b.user_id === user.id);
    if (!booking) return apiError(404, 'NOT_FOUND', 'Booking not found.');
    if (!db.settings.enable_self_cancellation) {
      return apiError(
        403,
        'FEATURE_DISABLED',
        'Cancelling is turned off by the sports office right now.',
      );
    }
    if (!cancelWindow(booking).canCancel) {
      return apiError(
        400,
        'CANCELLATION_WINDOW_CLOSED',
        "This booking can't be cancelled any more.",
      );
    }
    const { reason } = await readJson<CancelBookingInput>(request);
    booking.status = 'CANCELLED_BY_USER';
    booking.cancellation_reason = reason ?? null;
    return HttpResponse.json(toBooking(booking));
  }),
];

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
  spot: number,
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
    spot_no: spot,
    created_at: mockNow().toISOString(),
    no_show_at: null,
    no_show_by_name: null,
  };
}
