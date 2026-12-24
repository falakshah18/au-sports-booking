import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError, type ApiError } from '@/lib/api/client';
import {
  cancelBooking,
  createBooking,
  getMyBookings,
  getQuota,
  getSlots,
  getSports,
} from '@/lib/api/endpoints';
import type { Slot } from '@/lib/api/types';
import { istDateTime } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, newId, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The booking mocks must answer like the real API: GET /sports and GET /slots (#165, on main) and
 * POST /bookings (#169), POST /bookings/{id}/cancel (#52), GET /me/bookings and
 * GET /me/quota/today (#53): the same keys, the same error codes in the same order of checks.
 * Persona "Student – approved" (Ananya), mock clock 2:20 PM IST; Practice blocks Courts 1–2 at 6 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  setPersonaId('student_approved');
  ensureMockCsrfCookie();
});

const today = () => mockToday();
const at = (hhmm: string) => istDateTime(today(), hhmm);
// Slot and booking times, and GET /slots' server_time: IST, whole seconds, never Z (#54).
const IST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/;
// Other timestamps (created_at) keep Pydantic's microseconds when there are any.
const IST_ANY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?\+05:30$/;

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the request to fail');
}

function addMyBooking(venueId: number, start: string, end: string) {
  db.bookings.push({
    id: newId('b'),
    user_id: 'u-student-approved',
    venue_id: venueId,
    sport_id: db.venues.find((v) => v.id === venueId)!.sport_id,
    booking_date: today(),
    start_time: start,
    end_time: end,
    status: 'CONFIRMED',
    cancellation_reason: null,
    spot_no: 1,
    created_at: at('08:00'),
  });
}

function addBlock(venueId: number, start: string, end: string, reason: string) {
  db.blocks.push({
    id: newId('blk'),
    venue_id: venueId,
    recurrence_group_id: null,
    recurrence: null,
    block_date: today(),
    start_time: start,
    end_time: end,
    reason,
    created_by_name: 'Sonia Mehta',
    created_at: at('07:00'),
  });
}

const slotAt = (slots: Slot[], hhmm: string) =>
  slots.find((s) => Date.parse(s.start) === Date.parse(at(hhmm)))!;

describe('GET /slots (#165)', () => {
  it('sends exactly the real keys, with server_time and slot times in IST (+05:30)', async () => {
    const grid = await getSlots(1);
    expect(Object.keys(grid).sort()).toEqual(['date', 'server_time', 'sport_id', 'venues']);
    expect(grid.server_time).toMatch(IST);
    expect(Object.keys(grid.venues[0]).sort()).toEqual(['capacity', 'name', 'slots', 'venue_id']);
    const slot = grid.venues[0].slots[0];
    expect(Object.keys(slot).sort()).toEqual(
      [
        'block_reason',
        'booked_count',
        'capacity',
        'end',
        'is_mine',
        'my_booking_id',
        'spots_left',
        'start',
        'state',
      ].sort(),
    );
    expect(slot.start).toMatch(IST);
    expect(slot.end).toMatch(IST);
  });

  it('lists courts by name, then id', async () => {
    db.venues.push({ id: 99, sport_id: 1, name: 'Court 0', capacity: 1, is_active: true });
    const grid = await getSlots(1);
    expect(grid.venues.map((v) => v.name)).toEqual([
      'Court 0',
      'Court 1',
      'Court 2',
      'Court 3',
      'Court 4',
      'Court 5',
    ]);
  });

  it('state precedence is blocked > mine > past > full > limit > open (never last)', async () => {
    addBlock(3, at('10:00'), at('11:00'), 'Coaching'); // over and blocked
    addMyBooking(4, at('10:00'), at('11:00')); // over and mine
    addMyBooking(1, at('18:00'), at('19:00')); // mine and blocked (Practice)
    const grid = await getSlots(1);
    const court = (id: number) => grid.venues.find((v) => v.venue_id === id)!.slots;
    expect(slotAt(court(3), '10:00')).toMatchObject({ state: 'blocked', block_reason: 'Coaching' });
    expect(slotAt(court(4), '10:00')).toMatchObject({ state: 'mine', is_mine: true });
    expect(slotAt(court(1), '18:00')).toMatchObject({ state: 'blocked', is_mine: true });
    // Over and booked by someone else reads past; booked and still to come reads full, even
    // though the 10 AM booking above used today's Badminton limit (free times read limit).
    expect(slotAt(court(1), '08:00')).toMatchObject({ state: 'past', booked_count: 1 });
    expect(slotAt(court(1), '15:00')).toMatchObject({ state: 'full', booked_count: 1 });
    expect(slotAt(court(1), '16:00')).toMatchObject({ state: 'limit', booked_count: 0 });
    for (const venue of grid.venues) {
      for (const slot of venue.slots) expect(slot.state).not.toBe('last');
    }
  });

  it('every court has capacity 1: a free slot has 1 left, a booked one 0', async () => {
    const grid = await getSlots(1);
    for (const venue of grid.venues) {
      expect(venue.capacity).toBe(1);
      for (const slot of venue.slots) {
        expect(slot.capacity).toBe(1);
        expect(slot.spots_left).toBe(slot.booked_count === 0 ? 1 : 0);
      }
    }
  });

  it.each([
    ['no sport_id', ''],
    ['a word', '?sport_id=abc'],
    ['a decimal', '?sport_id=1.5'],
    ['past INTEGER range', `?sport_id=${2 ** 31}`],
    ['a malformed date', '?sport_id=1&date=12-12-2026'],
    ['an impossible date', '?sport_id=1&date=2026-02-30'],
  ])('%s is 422 VALIDATION_ERROR, as FastAPI answers', async (_name, query) => {
    const error = await failure(apiFetch(`/slots${query}`));
    expect(error).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(Array.isArray((error.details as { errors?: unknown }).errors)).toBe(true);
  });

  it('an unknown or closed sport is 404 NOT_FOUND; a day outside the window 400 INVALID_WINDOW', async () => {
    expect(await failure(getSlots(999))).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    db.sports.find((s) => s.id === 3)!.is_active = false;
    expect(await failure(getSlots(3))).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(await failure(getSlots(1, '2001-01-01'))).toMatchObject({
      status: 400,
      code: 'INVALID_WINDOW',
    });
  });
});

describe('GET /sports (#165)', () => {
  it('sends active sports by name with exactly { id, name, capacity } courts', async () => {
    const sports = await getSports();
    // The user's ten sports (18 Dec 2026), by name; sport 3 is "Lawn tennis", not "Tennis".
    expect(sports.map((s) => s.name)).toEqual([
      'Badminton',
      'Basketball',
      'Cricket',
      'Football',
      'Futsal',
      'Lawn tennis',
      'Pickleball',
      'Squash',
      'Table tennis',
      'Volleyball',
    ]);
    // The retired Squash Court 3 is never offered.
    expect(sports.find((s) => s.name === 'Squash')!.venues.map((v) => v.name)).toEqual([
      'Court 1',
      'Court 2',
    ]);
    expect(Object.keys(sports[0]).sort()).toEqual(
      ['daily_quota_override', 'id', 'name', 'slot_duration_override', 'venues'].sort(),
    );
    expect(Object.keys(sports[0].venues[0]).sort()).toEqual(['capacity', 'id', 'name']);
  });
});

describe('POST /bookings (#169)', () => {
  const fourPm = () => ({
    venue_id: 1,
    start_time: at('16:00'),
    end_time: at('17:00'),
    companions: 0,
  });

  it('answers 201 with exactly the BookingOut keys, times in IST', async () => {
    const booking = await createBooking(fourPm());
    expect(Object.keys(booking).sort()).toEqual(
      [
        'booked_count',
        'booking_date',
        'can_cancel',
        'cancel_until',
        'cancellation_reason',
        'cancelled_at',
        'capacity',
        'created_at',
        'end_time',
        'id',
        'player_count',
        'sport_id',
        'sport_name',
        'spot_no',
        'start_time',
        'status',
        'undo_until',
        'user_id',
        'venue_id',
        'venue_name',
      ].sort(),
    );
    expect(booking).toMatchObject({
      booking_date: today(),
      spot_no: 1,
      status: 'CONFIRMED',
      capacity: 1,
      booked_count: 1,
      cancelled_at: null,
    });
    // #52: the self-cancel window, from the same rule as the cancel endpoint.
    expect(booking.cancel_until).toBe(at('15:30'));
    expect(Date.parse(booking.undo_until!)).toBe(Date.parse(booking.created_at) + 3 * 60_000);
    // undo_until is a plain datetime like created_at (not a canonical IST time), so it keeps
    // created_at's microseconds when there are any.
    expect(booking.undo_until).toMatch(IST_ANY);
    expect(booking.can_cancel).toBe(true);
    for (const key of ['start_time', 'end_time'] as const) {
      expect(booking[key]).toMatch(IST);
    }
    expect(booking.created_at).toMatch(IST_ANY);
    expect(booking.start_time).toBe(at('16:00')); // no fraction when there is none, like Pydantic
  });

  it('an unknown court is 404 NOT_FOUND', async () => {
    expect(await failure(createBooking({ ...fourPm(), venue_id: 999 }))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it.each([
    ['not a generated slot', at('16:30'), at('17:30')],
    ['start after end', at('17:00'), at('16:00')],
    ['zero length', at('16:00'), at('16:00')],
  ])('%s is 400 INVALID_WINDOW', async (_name, start_time, end_time) => {
    expect(
      await failure(createBooking({ venue_id: 1, start_time, end_time, companions: 0 })),
    ).toMatchObject({
      status: 400,
      code: 'INVALID_WINDOW',
    });
  });

  it('a closed court or closed sport is 409 SLOT_UNAVAILABLE without a block reason', async () => {
    db.venues.find((v) => v.id === 1)!.is_active = false;
    const closedCourt = await failure(createBooking(fourPm()));
    expect(closedCourt).toMatchObject({ status: 409, code: 'SLOT_UNAVAILABLE' });
    expect(closedCourt.details).toBeUndefined();
    resetDb();
    db.sports.find((s) => s.id === 1)!.is_active = false;
    expect(await failure(createBooking(fourPm()))).toMatchObject({
      status: 409,
      code: 'SLOT_UNAVAILABLE',
    });
  });

  it('a block is checked before the time: a blocked slot that is over is SLOT_UNAVAILABLE', async () => {
    addBlock(3, at('10:00'), at('11:00'), 'Coaching');
    const error = await failure(
      createBooking({
        venue_id: 3,
        start_time: at('10:00'),
        end_time: at('11:00'),
        companions: 0,
      }),
    );
    expect(error).toMatchObject({ status: 409, code: 'SLOT_UNAVAILABLE' });
    expect(error.details).toEqual({ block_reason: 'Coaching' });
  });

  it('verification is checked before the court: a day after verified_until is ACCOUNT_UNVERIFIED', async () => {
    db.users.find((u) => u.id === 'u-student-approved')!.verified_until = '2001-01-01';
    db.venues.find((v) => v.id === 1)!.is_active = false;
    expect(await failure(createBooking(fourPm()))).toMatchObject({
      status: 403,
      code: 'ACCOUNT_UNVERIFIED',
    });
  });

  it('terms are checked after verification and before the court', async () => {
    const ananya = db.users.find((u) => u.id === 'u-student-approved')!;
    ananya.terms_accepted_at = null;
    db.venues.find((v) => v.id === 1)!.is_active = false;
    expect(await failure(createBooking(fourPm()))).toMatchObject({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    ananya.verified_until = '2001-01-01';
    expect(await failure(createBooking(fourPm()))).toMatchObject({
      status: 403,
      code: 'ACCOUNT_UNVERIFIED',
    });
  });

  it('a court someone else booked is 409 SLOT_FULL (the whole court is taken)', async () => {
    expect(
      await failure(
        createBooking({
          venue_id: 1,
          start_time: at('15:00'),
          end_time: at('16:00'),
          companions: 0,
        }),
      ),
    ).toMatchObject({ status: 409, code: 'SLOT_FULL' });
  });

  it.each([
    ['no venue_id', () => ({ start_time: at('16:00'), end_time: at('17:00') })],
    ['a string venue_id', () => ({ ...fourPm(), venue_id: 'one' })],
    [
      'times without an offset',
      () => ({ venue_id: 1, start_time: `${today()}T16:00:00`, end_time: `${today()}T17:00:00` }),
    ],
    ['an extra field (spot_no)', () => ({ ...fourPm(), spot_no: 1 })],
    ['a venue_id past INTEGER range', () => ({ ...fourPm(), venue_id: 2 ** 31 })],
    ['a negative venue_id past INTEGER range', () => ({ ...fourPm(), venue_id: -(2 ** 31) - 1 })],
    ['not an object', () => [fourPm()]],
  ])('%s is 422 VALIDATION_ERROR', async (_name, body) => {
    const before = db.bookings.length;
    const error = await failure(apiFetch('/bookings', { method: 'POST', body: body() }));
    expect(error).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.bookings.length).toBe(before);
  });

  it('staff book a court for themselves: 201 and one Activity log row (ADR-017)', async () => {
    setPersonaId('admin'); // Ravi accepted the current rules; staff have no ID check
    const before = db.audit.length;
    const booking = await createBooking({
      venue_id: 1,
      start_time: at('16:00'),
      end_time: at('17:00'),
      companions: 0,
    });
    expect(booking).toMatchObject({ user_id: 'u-ravi', status: 'CONFIRMED' });
    expect(db.audit.length).toBe(before + 1);
    expect(db.audit[0]).toMatchObject({
      actor_id: 'u-ravi',
      actor_role: 'admin',
      action_type: 'BOOKING_STAFF_SELF_CREATED',
      target_type: 'booking',
      target_id: booking.id,
    });
  });

  it('staff who have not accepted the current rules get 403 TERMS_NOT_ACCEPTED', async () => {
    setPersonaId('super_admin'); // Sonia has never accepted the rules
    const before = db.bookings.length;
    expect(
      await failure(
        createBooking({
          venue_id: 1,
          start_time: at('16:00'),
          end_time: at('17:00'),
          companions: 0,
        }),
      ),
    ).toMatchObject({ status: 403, code: 'TERMS_NOT_ACCEPTED' });
    expect(db.bookings.length).toBe(before);
  });

  it('staff use the same per-person quota as students (409 QUOTA_EXCEEDED)', async () => {
    setPersonaId('admin');
    await createBooking({
      venue_id: 1,
      start_time: at('16:00'),
      end_time: at('17:00'),
      companions: 0,
    });
    // Default daily quota 1 per sport: a second tennis court the same day is refused.
    expect(
      await failure(
        createBooking({
          venue_id: 2,
          start_time: at('17:00'),
          end_time: at('18:00'),
          companions: 0,
        }),
      ),
    ).toMatchObject({ status: 409, code: 'QUOTA_EXCEEDED' });
  });

  it('a personal-account Super admin gets 403 FORBIDDEN_ROLE and books nothing', async () => {
    const sonia = db.users.find((u) => u.id === 'u-sonia')!;
    sonia.email = 'sonia.personal@gmail.com';
    sonia.terms_accepted_at = at('08:00');
    sonia.terms_version = db.users.find((u) => u.id === 'u-ravi')!.terms_version;
    setPersonaId('super_admin');
    const before = db.bookings.length;
    expect(
      await failure(
        createBooking({
          venue_id: 1,
          start_time: at('16:00'),
          end_time: at('17:00'),
          companions: 0,
        }),
      ),
    ).toMatchObject({
      status: 403,
      code: 'FORBIDDEN_ROLE',
      message: 'Please sign in with your @ahduni.edu.in account to book courts.',
    });
    expect(db.bookings.length).toBe(before);
  });
});

describe('POST /bookings/{id}/cancel (#52)', () => {
  const fourPm = () => ({
    venue_id: 1,
    start_time: at('16:00'),
    end_time: at('17:00'),
    companions: 0,
  });
  const cancelRaw = (id: string, body: unknown) =>
    apiFetch(`/bookings/${id}/cancel`, { method: 'POST', body });

  it('answers 200 with the BookingOut keys, cancelled, can_cancel false', async () => {
    const booking = await createBooking(fourPm());
    const before = Math.floor(mockNow().getTime() / 1000) * 1000;
    const cancelled = await cancelBooking(booking.id);
    const after = mockNow().getTime();
    expect(Object.keys(cancelled).sort()).toEqual(Object.keys(booking).sort());
    expect(cancelled).toMatchObject({
      id: booking.id,
      status: 'CANCELLED_BY_USER',
      cancellation_reason: null,
      can_cancel: false,
      cancel_until: at('15:30'),
      undo_until: booking.undo_until,
    });
    // When it was cancelled: the server clock, in IST with no fraction (an IstDateTime).
    expect(cancelled.cancelled_at).toMatch(IST);
    expect(Date.parse(cancelled.cancelled_at!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(cancelled.cancelled_at!)).toBeLessThanOrEqual(after);
  });

  it('cleans the reason like the API: plain text, trimmed, blank is null', async () => {
    const first = await createBooking(fourPm());
    expect(
      (await cancelBooking(first.id, { reason: '  Sick\n\ntoday\u202e\u200b ' }))
        .cancellation_reason,
    ).toBe('Sick today');
    const second = await createBooking(fourPm());
    expect((await cancelBooking(second.id, { reason: ' \u200b ' })).cancellation_reason).toBe(null);
  });

  it.each([
    ['a reason over 200 characters', { reason: 'x'.repeat(201) }],
    ['a reason that is not text', { reason: 5 }],
    ['an extra field', { reason: 'Sick', status: 'CONFIRMED' }],
    ['not an object', ['Sick']],
  ])('%s is 422 VALIDATION_ERROR and cancels nothing', async (_name, body) => {
    const booking = await createBooking(fourPm());
    expect(await failure(cancelRaw(booking.id, body))).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(db.bookings.find((b) => b.id === booking.id)!.status).toBe('CONFIRMED');
  });

  it('self-cancel off: 403 FEATURE_DISABLED before the booking is looked up, fields null', async () => {
    db.settings.enable_self_cancellation = false;
    const booking = await createBooking(fourPm());
    expect(booking).toMatchObject({ cancel_until: null, undo_until: null, can_cancel: false });
    expect(await failure(cancelBooking('b-nobody'))).toMatchObject({
      status: 403,
      code: 'FEATURE_DISABLED',
    });
  });

  it("another student's or a missing booking is 404 NOT_FOUND", async () => {
    expect(await failure(cancelBooking('b-nobody'))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('a second cancel of your own is the same 200: the first reason and time are kept', async () => {
    // As the API (bookings.py, 23 Dec 2026): a retry after a lost response reads as the success.
    const booking = await createBooking(fourPm());
    const first = await cancelBooking(booking.id, { reason: 'First' });
    const again = await cancelBooking(booking.id, { reason: 'Second' });
    expect(again).toEqual(first);
    expect(again).toMatchObject({ status: 'CANCELLED_BY_USER', cancellation_reason: 'First' });
    expect(db.bookings.find((b) => b.id === booking.id)!.cancellation_reason).toBe('First');
  });

  it('a booking staff cancelled is still 409 BOOKING_ALREADY_CANCELLED, never a success', async () => {
    const booking = await createBooking(fourPm());
    const stored = db.bookings.find((b) => b.id === booking.id)!;
    stored.status = 'CANCELLED_BY_ADMIN';
    stored.cancellation_reason = 'Court lights not working';
    expect(await failure(cancelBooking(booking.id))).toMatchObject({
      status: 409,
      code: 'BOOKING_ALREADY_CANCELLED',
    });
    expect(stored).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: 'Court lights not working',
    });
  });

  it('staff cancel their own booking, with an Activity log row (ADR-017)', async () => {
    setPersonaId('admin');
    const booking = await createBooking(fourPm());
    const cancelled = await cancelBooking(booking.id);
    expect(cancelled).toMatchObject({ id: booking.id, status: 'CANCELLED_BY_USER' });
    expect(db.audit[0]).toMatchObject({
      actor_id: 'u-ravi',
      action_type: 'BOOKING_STAFF_SELF_CANCELLED',
      target_id: booking.id,
    });
  });

  it('a staff member cancelling twice gets 200 twice and one Activity log row', async () => {
    setPersonaId('admin');
    const booking = await createBooking(fourPm());
    const auditBefore = db.audit.length;
    const first = await cancelBooking(booking.id);
    expect(await cancelBooking(booking.id)).toEqual(first);
    const rows = db.audit.slice(0, db.audit.length - auditBefore);
    expect(rows.map((row) => row.action_type)).toEqual(['BOOKING_STAFF_SELF_CANCELLED']);
  });

  it("staff can't cancel a student's booking here: 404, like another student", async () => {
    const theirs = await createBooking(fourPm()); // Ananya's
    setPersonaId('admin');
    expect(await failure(cancelBooking(theirs.id))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(db.bookings.find((b) => b.id === theirs.id)!.status).toBe('CONFIRMED');
  });
});

describe('GET /me/bookings (#53)', () => {
  it('sends { upcoming, past, server_time }: BookingOut items, the server clock in IST', async () => {
    const booked = await createBooking({
      venue_id: 1,
      start_time: at('16:00'),
      end_time: at('17:00'),
      companions: 0,
    });
    const mine = await getMyBookings();
    expect(Object.keys(mine).sort()).toEqual(['past', 'server_time', 'upcoming']);
    expect(mine.server_time).toMatch(IST_ANY);
    const item = mine.upcoming.find((b) => b.id === booked.id)!;
    expect(Object.keys(item).sort()).toEqual(Object.keys(booked).sort());
    expect(item.can_cancel).toBe(true);
  });

  it.each(['super_admin', 'admin'] as const)(
    "%s gets only their own bookings, never a student's (ADR-017)",
    async (persona) => {
      addMyBooking(1, at('16:00'), at('17:00')); // Ananya's
      setPersonaId(persona);
      const mine = await getMyBookings();
      expect(mine).toMatchObject({ upcoming: [], past: [] });
      expect(mine.server_time).toMatch(IST_ANY);
    },
  );

  it("lists an Admin's own booking", async () => {
    setPersonaId('admin');
    const booked = await createBooking({
      venue_id: 1,
      start_time: at('16:00'),
      end_time: at('17:00'),
      companions: 0,
    });
    const mine = await getMyBookings();
    expect(mine.upcoming.map((b) => b.id)).toEqual([booked.id]);
  });

  it.each(['0', '201', 'x', '1.5', 'true'])('past_limit=%s is 422 VALIDATION_ERROR', async (v) => {
    expect(await failure(apiFetch(`/me/bookings?past_limit=${v}`))).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
  });

  it('past_limit caps the past list, newest first', async () => {
    const all = await getMyBookings();
    expect(all.past.length).toBeGreaterThan(1);
    const one = await apiFetch<typeof all>('/me/bookings?past_limit=1');
    expect(one.past.map((b) => b.id)).toEqual([all.past[0].id]);
  });
});

describe('GET /me/quota/today (#53)', () => {
  it('sends exactly the real keys; per_sport has no venue rows', async () => {
    const quota = await getQuota();
    expect(Object.keys(quota).sort()).toEqual(
      ['courts_used', 'date', 'max_courts_per_day', 'quota_scope', 'sports', 'venues'].sort(),
    );
    expect(quota).toMatchObject({ date: today(), quota_scope: 'per_sport', venues: [] });
    expect(Object.keys(quota.sports[0]).sort()).toEqual(
      ['limit', 'remaining', 'sport_id', 'sport_name', 'used'].sort(),
    );
  });

  it('per_court keeps the sport rows (their limits) and adds one row per open court', async () => {
    db.settings.quota_scope = 'per_court';
    const quota = await getQuota();
    expect(quota.sports.length).toBeGreaterThan(0);
    expect(quota.venues.length).toBeGreaterThan(0);
    expect(Object.keys(quota.venues[0]).sort()).toEqual(
      ['limit', 'name', 'remaining', 'used', 'venue_id'].sort(),
    );
  });

  it.each(['0', '20261211', 'tomorrow', '2026-02-30', `${mockToday()}T00:00`])(
    'date=%s is 422 VALIDATION_ERROR',
    async (date) => {
      expect(await failure(getQuota(date))).toMatchObject({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    },
  );

  it('a date outside [today, today + advance_booking_days] is 400 INVALID_WINDOW', async () => {
    for (const date of ['2001-01-01', '2999-01-01']) {
      expect(await failure(getQuota(date))).toMatchObject({ status: 400, code: 'INVALID_WINDOW' });
    }
  });

  it("staff get their own usage, not a student's (the same per-person quota, ADR-017)", async () => {
    addMyBooking(1, at('16:00'), at('17:00')); // Ananya's
    setPersonaId('admin');
    const quota = await getQuota();
    expect(quota.courts_used).toBe(0);
    expect(quota.sports.every((s) => s.used === 0)).toBe(true);
    const grid = await getSlots(1);
    const open = grid.venues
      .flatMap((v) => v.slots.map((slot) => ({ venue_id: v.venue_id, slot })))
      .find(({ slot }) => slot.state === 'open')!;
    await createBooking({
      venue_id: open.venue_id,
      start_time: open.slot.start,
      end_time: open.slot.end,
      companions: 0,
    });
    const after = await getQuota();
    expect(after.courts_used).toBe(1);
    expect(after.sports.find((s) => s.sport_id === 1)).toMatchObject({ used: 1, remaining: 0 });
  });
});
