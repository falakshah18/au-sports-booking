import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import { cancelBooking, createBooking, getMyBookings, getSlots } from '@/lib/api/endpoints';
import { addDays, addMinutes } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, resetDb } from '../db';
import { cancelWindow } from '../rules';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { currentMockTerms } from '../terms';
import { ensureMockCsrfCookie } from '../utils';

/** Booking mock rules (persona "Student – approved", clock 2:20 PM). */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

/** The student has accepted the current version of the terms (both stored fields, like the API). */
function acceptTerms(userId: string) {
  const user = db.users.find((u) => u.id === userId)!;
  user.terms_accepted_at = mockNow().toISOString();
  user.terms_version = currentMockTerms().version;
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('expected the request to fail');
}

async function errorCode(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error.code;
    throw error;
  }
  throw new Error('expected the request to fail');
}

/** Book Badminton Court 4 at 2 PM — free, and already running at 2:20 PM (a walk-in). */
async function bookWalkIn() {
  const grid = await getSlots(1);
  const court = grid.venues.find((v) => v.venue_id === 4)!;
  const slot = court.slots.find((s) => s.start.includes('T14:00'))!;
  expect(slot.state).toBe('open');
  return createBooking({ venue_id: 4, start_time: slot.start, end_time: slot.end, companions: 0 });
}

/** Badminton Court 1 at 4 PM today: free in the seed. */
async function fourPmCourt1() {
  const grid = await getSlots(1);
  const slot = grid.venues
    .find((v) => v.venue_id === 1)!
    .slots.find((s) => s.start.includes('T16:00'))!;
  return {
    venue_id: 1,
    start_time: slot.start,
    end_time: slot.end,
    companions: 0,
    state: slot.state,
  };
}

describe('self-cancel grace window (Rule 6: 3 minutes while now < end_time)', () => {
  it('lets a walk-in booking made mid-slot be undone', async () => {
    const booking = await bookWalkIn();
    // The real BookingOut sends undo_until (#52): created_at + 3 min, capped at the end time
    // (not the start time), the same rule the client and the mock server use.
    expect(Date.parse(booking.undo_until!)).toBe(addMinutes(booking.created_at, 3).getTime());
    expect(booking.can_cancel).toBe(true);
    const stored = db.bookings.find((b) => b.id === booking.id)!;
    expect(cancelWindow(stored).undoUntil.getTime()).toBe(
      addMinutes(booking.created_at, 3).getTime(),
    );
    const cancelled = await cancelBooking(booking.id);
    expect(cancelled.status).toBe('CANCELLED_BY_USER');
  });

  it('refuses once the grace window is over and the cutoff has passed', async () => {
    const booking = await bookWalkIn();
    db.bookings.find((b) => b.id === booking.id)!.created_at = addMinutes(
      booking.created_at,
      -10,
    ).toISOString();
    await expect(errorCode(cancelBooking(booking.id))).resolves.toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('with cutoff 0 allows cancelling strictly before the start, not once it has started', async () => {
    db.settings.self_cancel_cutoff_mins = 0;
    const booking = db.bookings.find(
      (b) => b.user_id === 'u-student-approved' && b.booking_date === mockToday(),
    )!;
    // Grace long over (booked at 10:05). One minute before the start: allowed.
    booking.start_time = addMinutes(mockNow(), 1).toISOString();
    booking.end_time = addMinutes(mockNow(), 61).toISOString();
    expect(cancelWindow(booking).canCancel).toBe(true);
    // Just started (cutoff 0 does not stretch past the start): refused.
    booking.start_time = addMinutes(mockNow(), -1).toISOString();
    expect(cancelWindow(booking).canCancel).toBe(false);
    await expect(errorCode(cancelBooking(booking.id))).resolves.toBe('CANCELLATION_WINDOW_CLOSED');
  });

  // As the API (bookings.py, raters 22 Dec 2026): a booking staff or a block cancelled is
  // "already cancelled" (409), not "too late"; only a CONFIRMED booking past its window is too late.
  it('refuses with BOOKING_ALREADY_CANCELLED when staff already cancelled the booking', async () => {
    const booking = await bookWalkIn();
    db.bookings.find((b) => b.id === booking.id)!.status = 'CANCELLED_BY_ADMIN';
    await expect(errorCode(cancelBooking(booking.id))).resolves.toBe('BOOKING_ALREADY_CANCELLED');
  });

  // 23 Dec 2026: the student's own cancel is idempotent. A retry after a lost response (or a
  // second tab) is the same success, even once the window has closed, and changes nothing.
  it('answers 200 again for a booking the student already cancelled, even past the window', async () => {
    const booking = await bookWalkIn();
    const first = await cancelBooking(booking.id, { reason: 'First' });
    const stored = db.bookings.find((b) => b.id === booking.id)!;
    stored.start_time = addMinutes(mockNow(), -50).toISOString(); // the window is long gone
    stored.created_at = addMinutes(mockNow(), -60).toISOString();
    const again = await cancelBooking(booking.id, { reason: 'Second' });
    expect(again).toMatchObject({
      id: booking.id,
      status: 'CANCELLED_BY_USER',
      cancellation_reason: 'First',
      cancelled_at: first.cancelled_at,
      can_cancel: false,
    });
  });

  it('answers FEATURE_DISABLED when self-cancellation is off', async () => {
    const booking = await bookWalkIn();
    db.settings.enable_self_cancellation = false;
    await expect(errorCode(cancelBooking(booking.id))).resolves.toBe('FEATURE_DISABLED');
  });
});

describe('booking window and My bookings', () => {
  it('rejects days outside [today, today + advance_booking_days]', async () => {
    await expect(errorCode(getSlots(1, addDays(mockToday(), -1)))).resolves.toBe('INVALID_WINDOW');
    await expect(errorCode(getSlots(1, addDays(mockToday(), 1)))).resolves.toBe('INVALID_WINDOW');
    db.settings.advance_booking_days = 1;
    const tomorrow = await getSlots(1, addDays(mockToday(), 1));
    expect(tomorrow.date).toBe(addDays(mockToday(), 1));
  });

  it('returns upcoming, past and the server time', async () => {
    const mine = await getMyBookings();
    expect(mine.upcoming.map((b) => b.venue_name)).toEqual(['Table 1']);
    expect(mine.past.some((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect(mine.server_time).toEqual(expect.any(String));
  });
});

describe('whole-court bookings (one booking takes the court)', () => {
  it('GET /slots never says "last" and every court and slot has capacity 1', async () => {
    db.settings.advance_booking_days = 1;
    for (const sport of db.sports.filter((s) => s.is_active)) {
      for (const date of [mockToday(), addDays(mockToday(), 1)]) {
        const grid = await getSlots(sport.id, date);
        expect(grid.venues.length).toBeGreaterThan(0);
        for (const court of grid.venues) {
          expect(court.capacity).toBe(1);
          for (const slot of court.slots) {
            expect(slot.state).not.toBe('last');
            expect(slot.capacity).toBe(1);
            expect([0, 1]).toContain(slot.booked_count);
            expect(slot.spots_left).toBe(1 - slot.booked_count);
          }
        }
      }
    }
  });

  it('a booked court reads "full" to everyone else and "mine" to the booker', async () => {
    const { state, ...input } = await fourPmCourt1();
    expect(state).toBe('open');
    const booking = await createBooking(input);
    expect(booking).toMatchObject({ capacity: 1, booked_count: 1, status: 'CONFIRMED' });

    const mine = (await getSlots(1)).venues
      .find((v) => v.venue_id === 1)!
      .slots.find((s) => s.start === input.start_time)!;
    expect(mine).toMatchObject({ state: 'mine', is_mine: true, my_booking_id: booking.id });

    setPersonaId('student_terms');
    acceptTerms('u-student-terms');
    const theirs = (await getSlots(1)).venues
      .find((v) => v.venue_id === 1)!
      .slots.find((s) => s.start === input.start_time)!;
    expect(theirs).toMatchObject({ state: 'full', is_mine: false, booked_count: 1, spots_left: 0 });
  });

  it('a second student booking the same court and time gets 409 SLOT_FULL', async () => {
    const { state: _state, ...input } = await fourPmCourt1();
    await createBooking(input);

    setPersonaId('student_terms');
    acceptTerms('u-student-terms');
    const before = db.bookings.length;
    await expect(errorOf(createBooking(input))).resolves.toEqual({
      status: 409,
      code: 'SLOT_FULL',
    });
    expect(db.bookings.length).toBe(before);
  });

  it('a court booked in the seed is SLOT_FULL for the approved student too', async () => {
    const grid = await getSlots(1);
    const slot = grid.venues
      .find((v) => v.venue_id === 1)!
      .slots.find((s) => s.start.includes('T15:00'))!;
    expect(slot.state).toBe('full');
    await expect(
      errorOf(
        createBooking({ venue_id: 1, start_time: slot.start, end_time: slot.end, companions: 0 }),
      ),
    ).resolves.toEqual({ status: 409, code: 'SLOT_FULL' });
  });

  it('booking the same slot twice is ALREADY_BOOKED_THIS_SLOT, not a second spot', async () => {
    const { state: _state, ...input } = await fourPmCourt1();
    await createBooking(input);
    await expect(errorCode(createBooking(input))).resolves.toBe('ALREADY_BOOKED_THIS_SLOT');
  });
});

describe('terms and conditions before booking', () => {
  it('POST /bookings answers 403 TERMS_NOT_ACCEPTED while the terms are not accepted', async () => {
    const { state: _state, ...input } = await fourPmCourt1();
    db.users.find((u) => u.id === 'u-student-approved')!.terms_accepted_at = null;
    const before = db.bookings.length;
    await expect(errorOf(createBooking(input))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    expect(db.bookings.length).toBe(before);
  });

  it('the just-approved persona cannot book until they accept', async () => {
    const { state: _state, ...input } = await fourPmCourt1();
    setPersonaId('student_terms');
    await expect(errorOf(createBooking(input))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    acceptTerms('u-student-terms');
    await expect(createBooking(input)).resolves.toMatchObject({ status: 'CONFIRMED' });
  });

  it('checks the terms before the court (a closed time still says TERMS_NOT_ACCEPTED)', async () => {
    db.users.find((u) => u.id === 'u-student-approved')!.terms_accepted_at = null;
    const grid = await getSlots(1);
    const closed = grid.venues
      .find((v) => v.venue_id === 1)!
      .slots.find((s) => s.state === 'blocked')!;
    await expect(
      errorCode(
        createBooking({
          venue_id: 1,
          start_time: closed.start,
          end_time: closed.end,
          companions: 0,
        }),
      ),
    ).resolves.toBe('TERMS_NOT_ACCEPTED');
  });
});
