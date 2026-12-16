import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  bulkApproveUsers,
  bulkRejectUsers,
  cancelPlayerBooking,
  deleteIdCardPhotos,
  getMe,
  getSlotRoster,
  getTodayBoard,
  listUsers,
  overrideBooking,
  updateUserStatus,
  updateUserVerification,
} from '@/lib/api/endpoints';
import type { BookingOverrideInput, BulkApproveInput, BulkRejectInput } from '@/lib/api/types';
import { VERIFICATION_EXPIRED } from '@/lib/cancellationReason';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { addMonths, OFFICE_CANCEL_REASON, runExpirySweep } from '../rules';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * Today / roster / override and ID-check endpoints, incl. the role matrix (403 FORBIDDEN_ROLE).
 * Mock clock: 2:20 PM IST, so the 2 PM slot started 20 minutes ago. One booking is one whole court.
 */
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const as = (persona: PersonaId) => setPersonaId(persona);
const at = (hhmm: string) => istDateTime(mockToday(), hhmm);

/** A mutation sent without the X-CSRF-Token header (the client always adds it). */
async function postWithoutCsrf(path: string, body: unknown) {
  const response = await fetch(new URL(`/api/v1${path}`, location.href), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as { error_code: string } };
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

function court1Bookings(hhmm: string) {
  const start = Date.parse(at(hhmm));
  return db.bookings.filter(
    (b) => b.venue_id === 1 && Date.parse(b.start_time) === start && b.status === 'CONFIRMED',
  );
}

describe('Today board and roster', () => {
  it('lists every active court with whole-court slots and the one booker (all staff)', async () => {
    as('admin');
    const board = await getTodayBoard();
    expect(board.venues.map((v) => `${v.sport_name} ${v.name}`)).toContain('Badminton Court 1');
    expect(board.venues.some((v) => v.name === 'Court 5')).toBe(false); // closed, no bookings
    expect(board.venues.every((v) => v.capacity === 1)).toBe(true);
    const court1 = board.venues.find((v) => v.venue_id === 1)!;
    const twoPm = court1.slots.find((s) => Date.parse(s.start) === Date.parse(at('14:00')))!;
    expect(twoPm).toMatchObject({ capacity: 1, booked_count: 1, spots_left: 0 });
    expect(twoPm.players).toHaveLength(1);
    expect(twoPm).not.toHaveProperty('no_show_allowed_from');
    expect(Object.keys(twoPm.players[0]).sort()).toEqual(
      ['booking_id', 'created_at', 'email', 'full_name', 'user_id'].sort(),
    );
    const fourPm = court1.slots.find((s) => Date.parse(s.start) === Date.parse(at('16:00')))!;
    expect(fourPm).toMatchObject({ booked_count: 0, spots_left: 1, players: [] });
    const sixPm = court1.slots.find((s) => Date.parse(s.start) === Date.parse(at('18:00')))!;
    expect(sixPm.block_reason).toBe('Practice');

    as('super_admin');
    await expect(getTodayBoard()).resolves.toMatchObject({ date: mockToday() });
  });

  it('returns one roster without no-show or programme fields, and 404 for an unknown court', async () => {
    as('admin');
    const roster = await getSlotRoster({ venue_id: 1, start: at('14:00') });
    expect(roster).toMatchObject({ name: 'Court 1', sport_name: 'Badminton', booked_count: 1 });
    expect(roster).not.toHaveProperty('no_show_allowed_from');
    expect(roster.players).toHaveLength(1);
    for (const key of ['program', 'admission_year', 'status', 'no_show_at']) {
      expect(roster.players[0]).not.toHaveProperty(key);
    }
    await expect(errorOf(getSlotRoster({ venue_id: 999, start: at('14:00') }))).resolves.toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('refuses the board to a student (403)', async () => {
    as('student_approved');
    await expect(errorOf(getTodayBoard())).resolves.toMatchObject({ status: 403 });
  });
});

describe('POST /admin/bookings/{id}/override', () => {
  const override = (id: string, action: string, reason?: string) =>
    overrideBooking(id, { action, reason } as unknown as BookingOverrideInput);

  it.each(['NO_SHOW', 'UNDO_NO_SHOW', 'cancel', ''])(
    'refuses the old or unknown action %j with 400 INVALID_OVERRIDE and changes nothing',
    async (action) => {
      as('super_admin');
      const [booking] = court1Bookings('14:00');
      await expect(errorOf(override(booking.id, action, 'Did not turn up'))).resolves.toEqual({
        status: 400,
        code: 'INVALID_OVERRIDE',
      });
      expect(booking.status).toBe('CONFIRMED');
      expect(db.audit.some((a) => a.target_id === booking.id)).toBe(false);
    },
  );

  it('cancels the booking only with a reason (Admin)', async () => {
    as('admin');
    const [booking] = court1Bookings('15:00');
    await expect(errorOf(cancelPlayerBooking(booking.id, '  '))).resolves.toEqual({
      status: 400,
      code: 'INVALID_OVERRIDE',
    });
    const cancelled = await cancelPlayerBooking(booking.id, 'Court needs repair');
    expect(cancelled).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: 'Court needs repair',
    });
    expect(db.audit[0].action_type).toBe('BOOKING_CANCELLED_BY_STAFF');
    expect(court1Bookings('15:00')).toHaveLength(0); // the court is free again
  });

  it('cancels with a reason as a Super admin too, via the generic override call', async () => {
    as('super_admin');
    const [booking] = court1Bookings('17:00');
    const cancelled = await override(booking.id, 'CANCEL', 'Inter-college match');
    expect(cancelled).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: 'Inter-college match',
    });
  });

  it('refuses the loser of a race with INVALID_OVERRIDE, and a game that has ended', async () => {
    as('admin');
    const [booking] = court1Bookings('15:00');
    // The student self-cancelled a moment earlier: the staff action loses.
    booking.status = 'CANCELLED_BY_USER';
    await expect(errorOf(cancelPlayerBooking(booking.id, 'Court repair'))).resolves.toEqual({
      status: 400,
      code: 'INVALID_OVERRIDE',
    });
    const [past] = court1Bookings('13:00');
    await expect(errorOf(cancelPlayerBooking(past.id, 'Court repair'))).resolves.toEqual({
      status: 400,
      code: 'INVALID_OVERRIDE',
    });
    expect(past.status).toBe('CONFIRMED');
  });

  it('needs CSRF and a staff member (a student gets 403)', async () => {
    as('admin');
    const [booking] = court1Bookings('15:00');
    const refused = await postWithoutCsrf(`/admin/bookings/${booking.id}/override`, {
      action: 'CANCEL',
      reason: 'Court repair',
    });
    expect(refused).toMatchObject({ status: 403, body: { error_code: 'CSRF_FAILED' } });
    as('student_approved');
    await expect(errorOf(cancelPlayerBooking(booking.id, 'Court repair'))).resolves.toMatchObject({
      status: 403,
    });
    expect(booking.status).toBe('CONFIRMED');
  });
});

describe('ID checks', () => {
  it('lists the waiting queue oldest first, for ID approvers only', async () => {
    as('admin');
    const waiting = await listUsers({ status: 'PENDING' });
    expect(waiting).toMatchObject({ total: 7, page: 1, page_size: 25, waiting_count: 7 });
    expect(waiting.oldest_waiting_since).toBe(waiting.items[0].id_card_uploaded_at);
    expect(waiting.items.map((s) => s.full_name)).toEqual([
      'Riya Shah',
      'Meera Vora',
      'Diya Joshi',
      'Ishaan Rao',
      'Kabir Mehta',
      'Neha Sharma',
      'Aarav Patel',
    ]);
    expect(waiting.items[0]).toMatchObject({
      // ADR-012: approving today stores today + verification_validity_months (6)
      proposed_verified_until: addMonths(mockToday(), 6),
      proposed_verified_until_source: 'validity_months',
      has_front_photo: true,
      has_back_photo: true,
      front_photo_url: '/api/v1/admin/users/u-riya/id-card/front',
      rejection: null,
    });
    const expiring = await listUsers({ status: 'APPROVED', expiring_within_days: 30 });
    expect(expiring.items.map((s) => s.full_name)).toEqual(['Farhan Qureshi', 'Lavanya Pillai']);
    // The header always describes the waiting queue, whatever the filter.
    expect(expiring).toMatchObject({ total: 2, waiting_count: 7 });

    // Both staff roles review IDs; a student never sees the queue.
    as('super_admin');
    await expect(listUsers({ status: 'PENDING' })).resolves.toMatchObject({ total: 7 });
    as('student_approved');
    await expect(errorOf(listUsers({ status: 'PENDING' }))).resolves.toMatchObject({
      status: 403,
    });
  });

  it('approves for verification_validity_months by default, or until the date the approver picked', async () => {
    as('admin');
    // ADR-012: no date needed — approval date + 6 months.
    const approved = await updateUserStatus('u-aarav', { status: 'APPROVED' });
    expect(approved).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: addMonths(mockToday(), 6),
    });

    const until = addDays(mockToday(), 200);
    const picked = await updateUserStatus('u-neha', { status: 'APPROVED', verified_until: until });
    expect(picked).toMatchObject({ verification_status: 'APPROVED', verified_until: until });

    // The Super admin can change the period on Booking rules; the next proposal follows it.
    db.settings.verification_validity_months = 12;
    const [riya] = (await listUsers({ status: 'PENDING', q: 'riya' })).items;
    expect(riya.proposed_verified_until).toBe(addMonths(mockToday(), 12));
  });

  it('a stale approve (someone already decided) is 409 INVALID_STATUS_TRANSITION', async () => {
    as('admin');
    const until = addDays(mockToday(), 200);
    await updateUserStatus('u-aarav', { status: 'APPROVED', verified_until: until });
    await expect(
      errorOf(
        updateUserStatus('u-aarav', {
          status: 'APPROVED',
          verified_until: until,
          expected_status: 'PENDING',
        }),
      ),
    ).resolves.toEqual({ status: 409, code: 'INVALID_STATUS_TRANSITION' });
  });

  it('pages the list and refuses what the API refuses (422)', async () => {
    as('admin');
    const first = await listUsers({ status: 'APPROVED', page: 1, page_size: 10 });
    const second = await listUsers({ status: 'APPROVED', page: 2, page_size: 10 });
    expect(first.items).toHaveLength(10);
    expect(first.total).toBeGreaterThan(20);
    expect(second).toMatchObject({ page: 2, page_size: 10, total: first.total });
    expect(second.items[0].id).not.toBe(first.items[0].id);

    for (const params of [
      { status: 'PENDING' as const, q: 'a' },
      { status: 'PENDING' as const, expiring_within_days: 30 },
      { status: 'APPROVED' as const, page_size: 101 },
    ]) {
      await expect(errorOf(listUsers(params))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('lists an approval past its end date as EXPIRED (effective status)', async () => {
    as('admin');
    db.users.find((u) => u.id === 'u-expiring-1')!.verified_until = addDays(mockToday(), -1);
    const expired = await listUsers({ status: 'EXPIRED' });
    expect(expired.items.map((s) => s.id)).toContain('u-expiring-1');
    const approved = await listUsers({ status: 'APPROVED', q: 'farhan' });
    expect(approved.total).toBe(0);
  });

  // backend resolve_verified_until: a picked date must be today .. today + 10 years, else
  // 400 VERIFICATION_EXPIRY_REQUIRED (the page then shows the date field), never a 422.
  it('refuses an approval date before today or over 10 years ahead with VERIFICATION_EXPIRY_REQUIRED', async () => {
    as('admin');
    for (const verified_until of [addDays(mockToday(), -1), addDays(mockToday(), 3700)]) {
      await expect(
        errorOf(updateUserStatus('u-aarav', { status: 'APPROVED', verified_until })),
      ).resolves.toEqual({ status: 400, code: 'VERIFICATION_EXPIRY_REQUIRED' });
    }
    // The edges are allowed: today, and exactly ten years from today.
    const today = mockToday();
    await expect(
      updateUserStatus('u-aarav', { status: 'APPROVED', verified_until: today }),
    ).resolves.toMatchObject({ verification_status: 'APPROVED', verified_until: today });
    const tenYears = `${Number(today.slice(0, 4)) + 10}${today.slice(4)}`;
    await expect(
      updateUserStatus('u-neha', { status: 'APPROVED', verified_until: tenYears }),
    ).resolves.toMatchObject({ verified_until: tenYears });
  });

  it('rejects with a reason code and the reason the student reads', async () => {
    as('admin');
    const rejected = await updateUserStatus('u-kabir', {
      status: 'REVOKED',
      reason_code: 'PHOTO_UNCLEAR',
      reason: 'Your photo is blurry or too dark.',
      expected_status: 'PENDING',
    });
    expect(rejected).toMatchObject({
      verification_status: 'REVOKED',
      rejection: { reason_code: 'PHOTO_UNCLEAR', message: 'Your photo is blurry or too dark.' },
    });
    expect(rejected.rejection?.rejected_by?.full_name).toBeTruthy();
    expect(db.audit[0].action_type).toBe('ID_REJECTED');
  });

  it("stores the code's default message when no reason is sent, but OTHER needs one", async () => {
    as('admin');
    await expect(
      errorOf(updateUserStatus('u-kabir', { status: 'REVOKED', reason_code: 'OTHER' })),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    const rejected = await updateUserStatus('u-kabir', {
      status: 'REVOKED',
      reason_code: 'NOT_AU_ID',
    });
    expect(rejected.rejection?.message).toMatch(/^This doesn't look like an Ahmedabad University/);
  });

  it('cleans a reject reason like the API: control characters out, then 5-300 characters', async () => {
    as('admin');
    // Only control characters and spaces: nothing left after cleaning.
    await expect(
      errorOf(
        updateUserStatus('u-kabir', {
          status: 'REVOKED',
          reason_code: 'OTHER',
          reason: '\u0001\u0002 \u0003\u0004\u0005\u0006',
        }),
      ),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      errorOf(updateUserStatus('u-kabir', { status: 'REVOKED', reason: 'x'.repeat(301) })),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.users.find((u) => u.id === 'u-kabir')!.verification_status).toBe('PENDING');

    const rejected = await updateUserStatus('u-kabir', {
      status: 'REVOKED',
      reason: '  Send\u0000 both sides.\u0007  ',
    });
    expect(rejected.rejection).toMatchObject({ reason_code: 'OTHER', message: 'Send both sides.' });
    // Rejecting again is a stale click.
    await expect(
      errorOf(updateUserStatus('u-kabir', { status: 'REVOKED', reason_code: 'NOT_AU_ID' })),
    ).resolves.toEqual({ status: 409, code: 'INVALID_STATUS_TRANSITION' });
  });

  it('does not count invisible characters and drops direction controls, like the API', async () => {
    as('admin');
    await expect(
      errorOf(
        updateUserStatus('u-kabir', {
          status: 'REVOKED',
          reason: '\u200b\u200c\u200d\u2060\u202e',
        }),
      ),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    const rejected = await updateUserStatus('u-kabir', {
      status: 'REVOKED',
      reason: 'Please \u202eretake\u202c it.',
    });
    expect(rejected.rejection?.message).toBe('Please retake it.');
  });

  it('refuses to reject a student who has not sent their details and photos', async () => {
    as('admin');
    await expect(
      errorOf(
        updateUserStatus('u-student-new', { status: 'REVOKED', reason_code: 'PHOTO_UNCLEAR' }),
      ),
    ).resolves.toEqual({ status: 400, code: 'INVALID_ONBOARDING' });
    expect(db.users.find((u) => u.id === 'u-student-new')!.verification_status).toBe('PENDING');
  });

  it('refuses nonsense paging with 422 and answers a page past the end with no items', async () => {
    as('admin');
    for (const params of [
      { page: 0 },
      { page: -1 },
      { page: 1.5 },
      { page_size: 0 },
      { page: Number.NaN },
    ]) {
      await expect(errorOf(listUsers({ status: 'APPROVED', ...params }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    const far = await listUsers({ status: 'APPROVED', page: 1_000_000 });
    expect(far.items).toEqual([]);
    expect(far.total).toBeGreaterThan(0);
    expect(far).toMatchObject({ page: 1_000_000, waiting_count: 7 });
  });

  it('answers 409 INVALID_STATUS_TRANSITION when expected_status is stale', async () => {
    as('admin');
    await updateUserStatus('u-kabir', {
      status: 'APPROVED',
      verified_until: addDays(mockToday(), 100),
    });
    await expect(
      errorOf(
        updateUserStatus('u-kabir', {
          status: 'REVOKED',
          reason_code: 'PHOTO_UNCLEAR',
          expected_status: 'PENDING',
        }),
      ),
    ).resolves.toEqual({ status: 409, code: 'INVALID_STATUS_TRANSITION' });
  });

  it('pages the list and refuses a one-character search', async () => {
    as('admin');
    const second = await listUsers({ status: 'PENDING', page: 2, page_size: 3 });
    expect(second).toMatchObject({ total: 7, page: 2, page_size: 3 });
    expect(second.items).toHaveLength(3);
    await expect(errorOf(listUsers({ status: 'PENDING', q: 'a' }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
  });

  it('revoking access cancels bookings that have not ended, with a reason naming the revocation', async () => {
    as('admin');
    await updateUserStatus('u-student-approved', {
      status: 'REVOKED',
      reason_code: 'OTHER',
      reason: 'Not a student',
    });
    const today = db.bookings.find(
      (b) => b.user_id === 'u-student-approved' && b.booking_date === mockToday(),
    )!;
    expect(today).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: OFFICE_CANCEL_REASON.accessRevoked,
    });
  });

  it('shortening verified_until cancels later bookings as VERIFICATION_EXPIRED', async () => {
    as('admin');
    const yesterday = addDays(mockToday(), -1);
    await updateUserVerification('u-student-approved', { verified_until: yesterday });
    const today = db.bookings.find(
      (b) => b.user_id === 'u-student-approved' && b.booking_date === mockToday(),
    )!;
    expect(today).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: VERIFICATION_EXPIRED,
    });
  });

  it('the expiry sweep expires students and cancels later bookings as VERIFICATION_EXPIRED', () => {
    const ananya = db.users.find((u) => u.id === 'u-student-approved')!;
    ananya.verified_until = addDays(mockToday(), -1);
    expect(runExpirySweep()).toBe(1);
    expect(ananya.verification_status).toBe('EXPIRED');
    expect(
      db.bookings.find((b) => b.user_id === ananya.id && b.booking_date === mockToday()),
    ).toMatchObject({ status: 'CANCELLED_BY_ADMIN', cancellation_reason: VERIFICATION_EXPIRED });
    expect(runExpirySweep()).toBe(0);
  });

  /** Each id with the upload time of the photos on file now (what an approver just looked at). */
  const seenNow = (...ids: string[]) =>
    ids.map((id) => ({
      user_id: id,
      expected_id_card_uploaded_at:
        db.users.find((u) => u.id === id)?.id_card_uploaded_at ?? '2026-01-01T09:00:00+05:30',
    }));

  it('bulk-approves everyone for 6 months (or one picked date), skipping decided students', async () => {
    as('super_admin');
    const sixMonths = await bulkApproveUsers({
      students: seenNow('u-riya', 'u-meera'),
      verified_until: null,
    });
    // #41: each approved student comes back with the date they got and where it came from.
    expect(sixMonths).toEqual({
      approved: [
        {
          id: 'u-riya',
          full_name: 'Riya Shah',
          verified_until: addMonths(mockToday(), 6),
          source: 'validity_months',
        },
        {
          id: 'u-meera',
          full_name: 'Meera Vora',
          verified_until: addMonths(mockToday(), 6),
          source: 'validity_months',
        },
      ],
      skipped: [],
      approved_count: 2,
    });
    expect(db.users.find((u) => u.id === 'u-meera')?.verified_until).toBe(
      addMonths(mockToday(), 6),
    );

    const until = addDays(mockToday(), 100);
    const picked = await bulkApproveUsers({
      students: seenNow('u-riya', 'u-diya'),
      verified_until: until,
    });
    // Riya is already approved, so only Diya is; the picked date is "manual".
    expect(picked).toEqual({
      approved: [
        { id: 'u-diya', full_name: 'Diya Joshi', verified_until: until, source: 'manual' },
      ],
      skipped: [{ id: 'u-riya', reason: 'NOT_PENDING' }],
      approved_count: 1,
    });
    expect(db.users.find((u) => u.id === 'u-diya')?.verified_until).toBe(until);

    await expect(
      errorOf(
        bulkApproveUsers({ students: seenNow('u-neha'), verified_until: addDays(mockToday(), -1) }),
      ),
    ).resolves.toEqual({ status: 400, code: 'VERIFICATION_EXPIRY_REQUIRED' });
  });

  it('bulk approve skips rejected, expired, staff and unknown ids, in request order', async () => {
    as('admin');
    const result = await bulkApproveUsers({
      students: seenNow('u-student-rejected', 'u-neha', 'u-student-expired', 'u-sonia', 'u-nobody'),
      verified_until: null,
    });
    expect(result.approved.map((a) => a.id)).toEqual(['u-neha']);
    expect(result.approved_count).toBe(1);
    expect(result.skipped).toEqual([
      { id: 'u-student-rejected', reason: 'NOT_PENDING' },
      { id: 'u-student-expired', reason: 'NOT_PENDING' },
      { id: 'u-sonia', reason: 'NOT_FOUND' },
      { id: 'u-nobody', reason: 'NOT_FOUND' },
    ]);
    expect(db.users.find((u) => u.id === 'u-student-rejected')!.verification_status).toBe(
      'REVOKED',
    );
  });

  it('bulk approve needs the seen photo time for every student, each listed once (422)', async () => {
    as('admin');
    for (const students of [
      [{ user_id: 'u-neha' }],
      [{ user_id: 'u-neha', expected_id_card_uploaded_at: null }],
      [...seenNow('u-neha'), ...seenNow('u-neha')],
    ]) {
      await expect(
        errorOf(
          bulkApproveUsers({
            students: students as BulkApproveInput['students'],
            verified_until: null,
          }),
        ),
      ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    }
    expect(db.users.find((u) => u.id === 'u-neha')!.verification_status).toBe('PENDING');
  });

  it('bulk approve skips only the student whose photos changed since they were seen', async () => {
    as('admin');
    const batch = seenNow('u-riya', 'u-meera');
    db.users.find((u) => u.id === 'u-meera')!.id_card_uploaded_at = new Date().toISOString();

    const result = await bulkApproveUsers({
      students: batch,
      verified_until: addDays(mockToday(), 100),
    });

    expect(result.approved.map((a) => a.id)).toEqual(['u-riya']);
    expect(result.skipped).toEqual([{ id: 'u-meera', reason: 'PHOTOS_CHANGED' }]);
    expect(db.users.find((u) => u.id === 'u-meera')!.verification_status).toBe('PENDING');
  });

  it('extends an expired student back to APPROVED', async () => {
    as('admin');
    const until = addDays(mockToday(), 60);
    const extended = await updateUserVerification('u-student-expired', { verified_until: until });
    expect(extended).toMatchObject({ verification_status: 'APPROVED', verified_until: until });
  });

  it('lets staff (not students) delete ID photos', async () => {
    as('student_approved');
    await expect(errorOf(deleteIdCardPhotos('u-student-approved'))).resolves.toMatchObject({
      status: 403,
    });
    // An Admin can do everything but the Booking rules page, so deleting photos too.
    as('admin');
    await deleteIdCardPhotos('u-student-approved');
    const ananya = db.users.find((u) => u.id === 'u-student-approved')!;
    expect(ananya).toMatchObject({
      verification_status: 'PENDING',
      onboarding_complete: false,
      id_card_uploaded_at: null,
    });
    expect(ananya.verified_until).toBeNull();
    expect(ananya.id_card_consent_at).toBeNull();
    // Her 5 PM booking today was cancelled, with a reason naming the ID-photo deletion.
    expect(
      db.bookings.find((b) => b.user_id === ananya.id && b.booking_date === mockToday()),
    ).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: OFFICE_CANCEL_REASON.idPhotosDeleted,
    });
  });

  it('keeps a REVOKED or EXPIRED student in their status and only removes the photos', async () => {
    as('super_admin');
    await deleteIdCardPhotos('u-student-expired');
    await deleteIdCardPhotos('u-student-rejected');
    const vikram = db.users.find((u) => u.id === 'u-student-expired')!;
    const rohan = db.users.find((u) => u.id === 'u-student-rejected')!;
    expect(vikram).toMatchObject({
      verification_status: 'EXPIRED',
      verified_until: addDays(mockToday(), -1),
      id_card_uploaded_at: null,
      id_card_consent_at: null,
      onboarding_complete: false,
    });
    expect(rohan).toMatchObject({ verification_status: 'REVOKED', id_card_uploaded_at: null });
    // No photos left: a second delete is 404.
    await expect(errorOf(deleteIdCardPhotos('u-student-rejected'))).resolves.toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('ID checks — one-off end dates (#148: today to 10 years ahead)', () => {
  const seen = (id: string) => ({
    user_id: id,
    // #41: always a photo time; an unknown id gets any well-formed one.
    expected_id_card_uploaded_at:
      db.users.find((u) => u.id === id)?.id_card_uploaded_at ?? '2026-01-01T09:00:00+05:30',
  });
  const approve = (id: string, verified_until: unknown) =>
    updateUserStatus(id, {
      status: 'APPROVED',
      verified_until: verified_until as string,
      expected_status: 'PENDING',
    });
  const bulk = (ids: string[], verified_until: unknown) =>
    bulkApproveUsers({ students: ids.map(seen), verified_until: verified_until as string });
  const tenYears = () => `${Number(mockToday().slice(0, 4)) + 10}${mockToday().slice(4)}`;

  it('accepts today and exactly 10 years ahead, one by one and in bulk', async () => {
    as('admin');
    await approve('u-riya', mockToday());
    expect(db.users.find((u) => u.id === 'u-riya')!.verified_until).toBe(mockToday());
    const result = await bulk(['u-meera'], tenYears());
    expect(result).toEqual({
      approved: [
        { id: 'u-meera', full_name: 'Meera Vora', verified_until: tenYears(), source: 'manual' },
      ],
      skipped: [],
      approved_count: 1,
    });
    expect(db.users.find((u) => u.id === 'u-meera')!.verified_until).toBe(tenYears());
  });

  it.each([
    ['yesterday', () => addDays(mockToday(), -1)],
    ['10 years and a day ahead', () => addDays(tenYears(), 1)],
  ])('refuses %s with 400 VERIFICATION_EXPIRY_REQUIRED and changes nothing', async (_l, date) => {
    as('admin');
    await expect(errorOf(approve('u-riya', date()))).resolves.toEqual({
      status: 400,
      code: 'VERIFICATION_EXPIRY_REQUIRED',
    });
    await expect(errorOf(bulk(['u-meera'], date()))).resolves.toEqual({
      status: 400,
      code: 'VERIFICATION_EXPIRY_REQUIRED',
    });
    expect(db.users.find((u) => u.id === 'u-riya')!.verification_status).toBe('PENDING');
    expect(db.users.find((u) => u.id === 'u-meera')!.verification_status).toBe('PENDING');
  });

  it.each([
    ['an impossible day', '2027-02-30'],
    ['an impossible month', '2027-13-01'],
    ['a short form', '2027-6-1'],
    ['a date-time', '2027-06-11T00:00:00+05:30'],
    ['words', 'next year'],
    ['a number', 20270611],
    ['an object', { date: '2027-06-11' }],
  ])(
    'refuses %s as a malformed date (422, as the API does) and changes nothing',
    async (_l, date) => {
      as('admin');
      await expect(errorOf(approve('u-riya', date))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
      await expect(errorOf(bulk(['u-meera'], date))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
      expect(db.users.find((u) => u.id === 'u-riya')!.verification_status).toBe('PENDING');
      expect(db.users.find((u) => u.id === 'u-meera')!.verification_status).toBe('PENDING');
    },
  );

  it('without a date, everyone gets today + verification_validity_months (31 Aug clamp)', async () => {
    as('admin');
    db.settings.verification_validity_months = 1;
    await approve('u-riya', null);
    expect(db.users.find((u) => u.id === 'u-riya')!.verified_until).toBe(addMonths(mockToday(), 1));
    db.settings.verification_validity_months = 60;
    await bulk(['u-meera'], null);
    expect(db.users.find((u) => u.id === 'u-meera')!.verified_until).toBe(
      addMonths(mockToday(), 60),
    );
  });

  it('bulk approve: an empty or missing student list is a 422, and decided students are skipped', async () => {
    as('admin');
    await expect(
      errorOf(bulkApproveUsers({ students: [], verified_until: null })),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(errorOf(bulkApproveUsers({ verified_until: null } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    const result = await bulk(['u-riya', 'u-nobody'], null);
    expect(result.approved.map((a) => a.id)).toEqual(['u-riya']);
    expect(result.approved_count).toBe(1);
    expect(result.skipped).toEqual([{ id: 'u-nobody', reason: 'NOT_FOUND' }]);
    expect(result).not.toHaveProperty('needs_verified_until');
  });
});

describe('ID checks — bulk approve request checks (#41)', () => {
  const photoTime = (id: string) => db.users.find((u) => u.id === id)!.id_card_uploaded_at!;
  const send = (students: unknown[]) =>
    bulkApproveUsers({ students: students as BulkApproveInput['students'], verified_until: null });

  it('every requested id lands in exactly one of approved / skipped, in request order', async () => {
    as('admin');
    db.users.find((u) => u.id === 'u-meera')!.id_card_uploaded_at = new Date().toISOString();
    const ids = ['u-diya', 'u-meera', 'u-nobody', 'u-riya', 'u-student-rejected'];
    const result = await send(
      ids.map((id) => ({
        user_id: id,
        expected_id_card_uploaded_at:
          id === 'u-meera'
            ? '2026-01-01T09:00:00+05:30'
            : (db.users.find((u) => u.id === id)?.id_card_uploaded_at ?? '2026-01-01T09:00:00Z'),
      })),
    );
    expect(result.approved.map((a) => a.id)).toEqual(['u-diya', 'u-riya']);
    expect(result.skipped).toEqual([
      { id: 'u-meera', reason: 'PHOTOS_CHANGED' },
      { id: 'u-nobody', reason: 'NOT_FOUND' },
      { id: 'u-student-rejected', reason: 'NOT_PENDING' },
    ]);
    expect(result.approved_count).toBe(result.approved.length);
    expect(
      [...result.approved.map((a) => a.id), ...result.skipped.map((s) => s.id)].sort(),
    ).toEqual([...ids].sort());
  });

  it('the same instant written with another offset is not "new photos"', async () => {
    as('admin');
    const utc = new Date(Date.parse(photoTime('u-riya'))).toISOString();
    const result = await send([{ user_id: 'u-riya', expected_id_card_uploaded_at: utc }]);
    expect(result.approved.map((a) => a.id)).toEqual(['u-riya']);
  });

  it('refuses more than 100 students with 422 and takes exactly 100', async () => {
    as('admin');
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        user_id: `u-ghost-${i}`,
        expected_id_card_uploaded_at: '2026-01-01T09:00:00+05:30',
      }));
    await expect(errorOf(send(many(101)))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    const result = await send(many(100));
    expect(result.approved_count).toBe(0);
    expect(result.skipped).toHaveLength(100);
  });

  it.each([
    ['garbage', 'yesterday-ish'],
    ['a number', 1765440000000],
    ['an empty string', ''],
  ])('refuses a photo time that is %s with 422', async (_l, time) => {
    as('admin');
    await expect(
      errorOf(send([{ user_id: 'u-riya', expected_id_card_uploaded_at: time }])),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.users.find((u) => u.id === 'u-riya')!.verification_status).toBe('PENDING');
  });

  it.each([
    ['missing', { expected_id_card_uploaded_at: '2026-01-01T09:00:00+05:30' }],
    ['null', { user_id: null, expected_id_card_uploaded_at: '2026-01-01T09:00:00+05:30' }],
    ['a number', { user_id: 7, expected_id_card_uploaded_at: '2026-01-01T09:00:00+05:30' }],
    ['not an object', 'u-riya'],
    ['null itself', null],
  ])(
    'refuses a student entry whose user_id is %s with 422 (never a 200 without an id)',
    async (_l, entry) => {
      as('admin');
      await expect(
        errorOf(
          send([{ user_id: 'u-riya', expected_id_card_uploaded_at: photoTime('u-riya') }, entry]),
        ),
      ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
      // Nothing in the batch is approved when the request itself is malformed.
      expect(db.users.find((u) => u.id === 'u-riya')!.verification_status).toBe('PENDING');
    },
  );
});

describe('ID checks — bulk reject (Dec 14 feedback)', () => {
  const seen = (id: string) => ({
    user_id: id,
    expected_id_card_uploaded_at:
      db.users.find((u) => u.id === id)?.id_card_uploaded_at ?? '2026-01-01T09:00:00+05:30',
  });
  const reject = (ids: string[], rest: Partial<BulkRejectInput> = {}) =>
    bulkRejectUsers({ students: ids.map(seen), reason_code: 'PHOTO_UNCLEAR', ...rest });
  const send = (body: unknown) => bulkRejectUsers(body as BulkRejectInput);
  const student = (id: string) => db.users.find((u) => u.id === id)!;
  const PENDING_IDS = ['u-riya', 'u-meera', 'u-diya'];
  /** ID_REJECTED rows written by this test (the seed already holds older ones). */
  let seededAudit = 0;
  const newRejections = () =>
    db.audit.slice(0, db.audit.length - seededAudit).filter((a) => a.action_type === 'ID_REJECTED');
  beforeEach(() => {
    seededAudit = db.audit.length;
  });

  it('rejects several waiting students with one reason and writes one audit row each', async () => {
    as('admin');
    const result = await reject(PENDING_IDS, {
      reason_code: 'OTHER',
      reason: 'Please send both sides of your card.',
    });
    expect(result).toEqual({
      rejected: [
        { id: 'u-riya', full_name: 'Riya Shah' },
        { id: 'u-meera', full_name: 'Meera Vora' },
        { id: 'u-diya', full_name: 'Diya Joshi' },
      ],
      skipped: [],
      rejected_count: 3,
    });
    for (const id of PENDING_IDS) {
      expect(student(id)).toMatchObject({
        verification_status: 'REVOKED',
        rejection_code: 'OTHER',
        rejection_reason: 'Please send both sides of your card.',
        rejected_by_name: 'Ravi Kumar',
      });
      expect(student(id).rejected_at).toBeTruthy();
    }
    const rows = newRejections();
    expect(rows.map((a) => a.target_id).sort()).toEqual([...PENDING_IDS].sort());
    expect(rows[0].details).toMatchObject({
      reason_code: 'OTHER',
      before: { verification_status: 'PENDING' },
      after: { verification_status: 'REVOKED' },
    });
    // They leave the waiting queue.
    const waiting = await listUsers({ status: 'PENDING' });
    expect(waiting.total).toBe(4);
    expect(waiting.items.map((s) => s.id)).not.toContain('u-riya');
  });

  it("stores the code's default message when no reason is sent", async () => {
    as('super_admin');
    await reject(['u-kabir'], { reason_code: 'NOT_AU_ID' });
    expect(student('u-kabir')).toMatchObject({
      verification_status: 'REVOKED',
      rejection_code: 'NOT_AU_ID',
    });
    expect(student('u-kabir').rejection_reason).toMatch(
      /^This doesn't look like an Ahmedabad University/,
    );
  });

  it('skips each student on their own: NOT_FOUND, NOT_PENDING, PHOTOS_CHANGED, INCOMPLETE', async () => {
    as('admin');
    const batch = [
      'u-riya',
      'u-nobody',
      'u-sonia', // staff, not a student
      'u-student-approved',
      'u-student-rejected',
      'u-meera',
      'u-neha',
    ].map(seen);
    // Meera sent new photos after the approver looked; Neha's onboarding isn't finished.
    student('u-meera').id_card_uploaded_at = new Date().toISOString();
    student('u-neha').onboarding_complete = false;
    const result = await send({ students: batch, reason_code: 'PHOTO_UNCLEAR' });
    expect(result.rejected).toEqual([{ id: 'u-riya', full_name: 'Riya Shah' }]);
    expect(result.rejected_count).toBe(1);
    expect(result.skipped).toEqual([
      { id: 'u-nobody', reason: 'NOT_FOUND' },
      { id: 'u-sonia', reason: 'NOT_FOUND' },
      { id: 'u-student-approved', reason: 'NOT_PENDING' },
      { id: 'u-student-rejected', reason: 'NOT_PENDING' },
      { id: 'u-meera', reason: 'PHOTOS_CHANGED' },
      { id: 'u-neha', reason: 'INCOMPLETE' },
    ]);
    expect(student('u-meera').verification_status).toBe('PENDING');
    expect(student('u-neha').verification_status).toBe('PENDING');
    expect(student('u-student-approved').verification_status).toBe('APPROVED');
    expect(newRejections().map((a) => a.target_id)).toEqual(['u-riya']);
  });

  it('rejecting the same student twice skips them the second time (NOT_PENDING)', async () => {
    as('admin');
    await reject(['u-riya']);
    const again = await reject(['u-riya']);
    expect(again).toEqual({
      rejected: [],
      skipped: [{ id: 'u-riya', reason: 'NOT_PENDING' }],
      rejected_count: 0,
    });
  });

  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      user_id: `u-ghost-${i}`,
      expected_id_card_uploaded_at: '2026-01-01T09:00:00+05:30',
    }));

  it.each<[string, () => unknown]>([
    ['an empty list', () => ({ students: [], reason_code: 'PHOTO_UNCLEAR' })],
    ['no list', () => ({ reason_code: 'PHOTO_UNCLEAR' })],
    ['more than 100 students', () => ({ students: many(101), reason_code: 'PHOTO_UNCLEAR' })],
    [
      'the same student twice',
      () => ({ students: [seen('u-riya'), seen('u-riya')], reason_code: 'PHOTO_UNCLEAR' }),
    ],
    [
      'a missing photo time',
      () => ({ students: [{ user_id: 'u-riya' }], reason_code: 'PHOTO_UNCLEAR' }),
    ],
    [
      'a garbage photo time',
      () => ({
        students: [{ user_id: 'u-riya', expected_id_card_uploaded_at: 'soon' }],
        reason_code: 'PHOTO_UNCLEAR',
      }),
    ],
    [
      'an entry without a user_id',
      () => ({
        students: [seen('u-riya'), { expected_id_card_uploaded_at: '2026-01-01T09:00:00Z' }],
        reason_code: 'PHOTO_UNCLEAR',
      }),
    ],
    ['an unknown reason code', () => ({ students: [seen('u-riya')], reason_code: 'UGLY' })],
    ['no reason code', () => ({ students: [seen('u-riya')] })],
    [
      'the removed PROGRAM_YEAR_MISMATCH code',
      () => ({ students: [seen('u-riya')], reason_code: 'PROGRAM_YEAR_MISMATCH' }),
    ],
    ['OTHER without a reason', () => ({ students: [seen('u-riya')], reason_code: 'OTHER' })],
    [
      'OTHER with only spaces and control characters',
      () => ({ students: [seen('u-riya')], reason_code: 'OTHER', reason: ' \u0001\u0002  ' }),
    ],
    [
      'a reason under 5 characters',
      () => ({ students: [seen('u-riya')], reason_code: 'OTHER', reason: 'Nope' }),
    ],
    [
      'a reason that is 5 characters only with invisible ones',
      () => ({
        students: [seen('u-riya')],
        reason_code: 'OTHER',
        reason: 'No​​​pe',
      }),
    ],
    [
      'a reason over 300 characters',
      () => ({ students: [seen('u-riya')], reason_code: 'PHOTO_UNCLEAR', reason: 'x'.repeat(301) }),
    ],
  ])('refuses %s with 422 and rejects nobody', async (_label, body) => {
    as('admin');
    await expect(errorOf(send(body()))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(student('u-riya').verification_status).toBe('PENDING');
    expect(newRejections()).toEqual([]);
  });

  it('takes exactly 100 students and a reason of exactly 5 or 300 characters', async () => {
    as('admin');
    const hundred = await send({ students: many(100), reason_code: 'PHOTO_UNCLEAR' });
    expect(hundred).toMatchObject({ rejected_count: 0 });
    expect(hundred.skipped).toHaveLength(100);
    await reject(['u-riya'], { reason_code: 'OTHER', reason: 'Retry' });
    expect(student('u-riya').rejection_reason).toBe('Retry');
    await reject(['u-meera'], { reason_code: 'OTHER', reason: 'y'.repeat(300) });
    expect(student('u-meera').rejection_reason).toBe('y'.repeat(300));
  });

  it('cleans HTML-looking and control characters out of the reason, storing it as text', async () => {
    as('admin');
    await reject(['u-riya', 'u-meera'], {
      reason_code: 'OTHER',
      reason: '  <b>Retake</b>\u0000 the ‮photo‬ <script>alert(1)</script>\u0007 ',
    });
    for (const id of ['u-riya', 'u-meera']) {
      // Control and direction characters go; the markup is kept as plain text (React escapes it).
      expect(student(id).rejection_reason).toBe(
        '<b>Retake</b> the photo <script>alert(1)</script>',
      );
    }
  });

  it('needs CSRF; Admin and Super admin may, a student gets 403', async () => {
    as('admin');
    const refused = await postWithoutCsrf('/admin/users/bulk-reject', {
      students: [seen('u-riya')],
      reason_code: 'PHOTO_UNCLEAR',
    });
    expect(refused).toMatchObject({ status: 403, body: { error_code: 'CSRF_FAILED' } });
    expect(student('u-riya').verification_status).toBe('PENDING');

    as('student_approved');
    await expect(errorOf(reject(['u-riya']))).resolves.toMatchObject({ status: 403 });
    expect(student('u-riya').verification_status).toBe('PENDING');

    as('super_admin');
    await expect(reject(['u-riya'])).resolves.toMatchObject({ rejected_count: 1 });
    as('admin');
    await expect(reject(['u-meera'])).resolves.toMatchObject({ rejected_count: 1 });
  });
});

describe('ID checks — approval and renewal show the terms again', () => {
  const ACCEPTED = '2026-08-02T15:20:00+05:30';
  const user = (id: string) => db.users.find((u) => u.id === id)!;
  async function mustAcceptTerms(persona: PersonaId) {
    as(persona);
    return (await getMe())!.must_accept_terms;
  }

  it('approving one student clears terms_accepted_at, so their GET /me asks for the terms', async () => {
    user('u-aarav').terms_accepted_at = ACCEPTED; // accepted on an earlier approval
    as('admin');
    await updateUserStatus('u-aarav', { status: 'APPROVED', expected_status: 'PENDING' });
    expect(user('u-aarav').terms_accepted_at).toBeNull();
    await expect(mustAcceptTerms('student_pending')).resolves.toBe(true);
  });

  it('bulk approval clears terms_accepted_at for every approved student', async () => {
    user('u-aarav').terms_accepted_at = ACCEPTED;
    user('u-neha').terms_accepted_at = ACCEPTED;
    as('super_admin');
    const result = await bulkApproveUsers({
      students: ['u-aarav', 'u-neha'].map((id) => ({
        user_id: id,
        expected_id_card_uploaded_at: user(id).id_card_uploaded_at!,
      })),
      verified_until: null,
    });
    expect(result.approved_count).toBe(2);
    expect(user('u-neha').terms_accepted_at).toBeNull();
    await expect(mustAcceptTerms('student_pending')).resolves.toBe(true);
  });

  it('renewing an expired student clears it too', async () => {
    user('u-student-expired').terms_accepted_at = ACCEPTED;
    as('admin');
    await updateUserVerification('u-student-expired', {
      verified_until: addDays(mockToday(), 60),
    });
    expect(user('u-student-expired').terms_accepted_at).toBeNull();
    await expect(mustAcceptTerms('student_expired')).resolves.toBe(true);
  });

  it('extending verified_until clears it; shortening it does not', async () => {
    await expect(mustAcceptTerms('student_approved')).resolves.toBe(false);
    const ananya = user('u-student-approved');
    const until = ananya.verified_until!;

    as('admin');
    await updateUserVerification(ananya.id, { verified_until: addDays(until, -30) });
    expect(ananya.terms_accepted_at).toBe(ACCEPTED);
    await expect(mustAcceptTerms('student_approved')).resolves.toBe(false);

    // Setting the same date again is not an extension either.
    as('admin');
    await updateUserVerification(ananya.id, { verified_until: addDays(until, -30) });
    await expect(mustAcceptTerms('student_approved')).resolves.toBe(false);

    as('admin');
    await updateUserVerification(ananya.id, { verified_until: addDays(until, 30) });
    expect(ananya.terms_accepted_at).toBeNull();
    await expect(mustAcceptTerms('student_approved')).resolves.toBe(true);
  });

  it('rejecting (one or in bulk) does not touch terms_accepted_at', async () => {
    user('u-riya').terms_accepted_at = ACCEPTED;
    as('admin');
    await bulkRejectUsers({
      students: [
        { user_id: 'u-riya', expected_id_card_uploaded_at: user('u-riya').id_card_uploaded_at! },
      ],
      reason_code: 'PHOTO_UNCLEAR',
    });
    expect(user('u-riya').terms_accepted_at).toBe(ACCEPTED);
  });
});
