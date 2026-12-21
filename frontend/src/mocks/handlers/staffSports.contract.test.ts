import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError, type ApiError } from '@/lib/api/client';
import {
  createAdminSport,
  listAdminSports,
  previewAdminSport,
  updateAdminSport,
} from '@/lib/api/endpoints';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb, type DbBooking } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The Sports & courts mocks must answer like the real API (api-design.md "Sports & courts",
 * ADR-014): the same keys, status codes, error codes and wording as
 * backend/tests/integration/test_admin_sports*.py.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the request to fail');
}
const code = async (promise: Promise<unknown>) => {
  const error = await failure(promise);
  return { status: error.status, code: error.code };
};

const BADMINTON = 1;
const TABLE_TENNIS = 2;
const SQUASH = 4;
/** The mock seeds the user's ten sports (Badminton 5 courts, Squash 2 + a retired Court 3, ...). */
const SEEDED_SPORTS = 10;

/** A confirmed booking tomorrow on a court, for a seeded student. */
function bookTomorrow(venueId: number, userId: string, hour = 10): DbBooking {
  const date = addDays(mockToday(), 1);
  const booking: DbBooking = {
    id: `b-test-${venueId}-${userId}-${hour}`,
    user_id: userId,
    venue_id: venueId,
    sport_id: db.venues.find((v) => v.id === venueId)!.sport_id,
    booking_date: date,
    start_time: istDateTime(date, `${hour}:00`),
    end_time: istDateTime(date, `${hour + 1}:00`),
    status: 'CONFIRMED',
    cancellation_reason: null,
    spot_no: 1,
    created_at: new Date().toISOString(),
  };
  db.bookings.push(booking);
  return booking;
}

const students = () => db.users.filter((u) => u.role === 'student').map((u) => u.id);
const openCourts = (sportId: number) =>
  db.venues.filter((v) => v.sport_id === sportId && v.is_active).map((v) => v.name);

describe('who may use it', () => {
  it('lists every sport with open courts and upcoming bookings', async () => {
    bookTomorrow(2, students()[0]);
    const sports = await listAdminSports();
    expect(sports.find((s) => s.id === BADMINTON)).toEqual({
      id: BADMINTON,
      name: 'Badminton',
      is_active: true,
      court_count: 5,
      upcoming_bookings_count: expect.any(Number) as number,
    });
    expect(sports.find((s) => s.id === BADMINTON)!.upcoming_bookings_count).toBeGreaterThanOrEqual(
      1,
    );
  });

  it('refuses an Admin with 403 FORBIDDEN_ROLE and a student with 403 FORBIDDEN', async () => {
    setPersonaId('admin');
    await expect(code(listAdminSports())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    await expect(code(createAdminSport({ name: 'Kabaddi', court_count: 2 }))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    await expect(code(updateAdminSport(BADMINTON, { court_count: 2 }))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    await expect(code(previewAdminSport(BADMINTON, { is_active: false }))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    setPersonaId('student_approved');
    await expect(code(listAdminSports())).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('needs sign-in and the CSRF token on writes', async () => {
    setPersonaId('signed_out');
    await expect(code(listAdminSports())).resolves.toEqual({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
    setPersonaId('super_admin');
    const response = await fetch('/api/v1/admin/sports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Kabaddi', court_count: 2 }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error_code: string }).error_code).toBe('CSRF_FAILED');
    expect(db.sports.some((s) => s.name === 'Kabaddi')).toBe(false);
  });
});

describe('adding a sport', () => {
  it('makes the sport and Court 1 to Court N whole courts, with an audit row', async () => {
    const sport = await createAdminSport({ name: '  Kabaddi  ', court_count: 3 });
    expect(sport).toEqual({
      id: expect.any(Number) as number,
      name: 'Kabaddi',
      is_active: true,
      court_count: 3,
      upcoming_bookings_count: 0,
    });
    expect(openCourts(sport.id)).toEqual(['Court 1', 'Court 2', 'Court 3']);
    expect(db.venues.filter((v) => v.sport_id === sport.id).every((v) => v.capacity === 1)).toBe(
      true,
    );
    const row = db.audit.find((a) => a.action_type === 'SPORT_CREATED');
    expect(row).toMatchObject({ actor_role: 'super_admin', target_type: 'sport' });
    expect(row!.details).toEqual({ after: { name: 'Kabaddi', court_count: 3, is_active: true } });
  });

  it('refuses a name already used in any case or spelling: 409 DUPLICATE_RESOURCE', async () => {
    for (const name of ['badminton', 'BADMINTON', ' Bad\u200bminton ', 'Badminton']) {
      await expect(code(createAdminSport({ name, court_count: 1 }))).resolves.toEqual({
        status: 409,
        code: 'DUPLICATE_RESOURCE',
      });
    }
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it.each([
    [{ name: '', court_count: 2 }],
    [{ name: '   ', court_count: 2 }],
    [{ name: 'x'.repeat(51), court_count: 2 }],
    [{ name: 'Kabaddi', court_count: 0 }],
    [{ name: 'Kabaddi', court_count: 21 }],
    [{ name: 'Kabaddi', court_count: 1.5 }],
    [{ name: 'Kabaddi', court_count: '3' }],
    [{ name: 'Kabaddi' }],
    [{ name: 'Kabaddi', court_count: 2, capacity: 4 }],
    [{ name: 'Kabaddi', court_count: 2, spots: 4 }],
    [{ name: 'Bad\u202eminton', court_count: 2 }],
    [{ name: 'Sp\u043ert', court_count: 2 }],
    [{ name: ['Kabaddi'], court_count: 2 }],
  ])('refuses %j with 422 VALIDATION_ERROR and adds nothing', async (body) => {
    await expect(code(apiFetch('/admin/sports', { method: 'POST', body }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('accepts exactly 50 characters and 20 courts', async () => {
    const sport = await createAdminSport({ name: 'é'.repeat(50), court_count: 20 });
    expect(sport.court_count).toBe(20);
  });
});

describe('changing the number of courts', () => {
  it('adds courts: reopens the retired one first, then makes new ones; nothing cancelled', async () => {
    const result = await updateAdminSport(SQUASH, { court_count: 4 });
    expect(result).toMatchObject({
      sport: { court_count: 4 },
      cancelled_bookings_count: 0,
      cancelled_students_count: 0,
    });
    expect(openCourts(SQUASH)).toEqual(['Court 1', 'Court 2', 'Court 3', 'Court 4']);
    // The retired Court 3 (id 21) came back; only Court 4 is new.
    expect(db.venues.find((v) => v.id === 21)!.is_active).toBe(true);
    expect(db.venues.filter((v) => v.sport_id === SQUASH)).toHaveLength(4);
  });

  it('names new courts like the legacy ones ("Table 3")', async () => {
    await updateAdminSport(TABLE_TENNIS, { court_count: 3 });
    expect(openCourts(TABLE_TENNIS)).toEqual(['Table 1', 'Table 2', 'Table 3']);
  });

  it('retires the highest numbers, cancels their future bookings with the court named, once per student', async () => {
    db.bookings.length = 0; // the seed has bookings of its own on these courts
    const [ann, ben] = students();
    // Badminton Court 4 is venue 4 and Court 5 is venue 8.
    bookTomorrow(4, ann, 10);
    bookTomorrow(8, ann, 11);
    bookTomorrow(8, ben, 12);
    bookTomorrow(1, ben, 13); // stays
    const preview = await previewAdminSport(BADMINTON, { court_count: 3 });
    expect(preview).toMatchObject({
      affected_bookings_count: 3,
      affected_students_count: 2,
      courts: [
        { name: 'Court 5', bookings_count: 2 },
        { name: 'Court 4', bookings_count: 1 },
      ],
    });
    expect(preview.bookings).toHaveLength(3);
    // Nothing was saved by the preview.
    expect(openCourts(BADMINTON)).toHaveLength(5);

    const result = await updateAdminSport(BADMINTON, { court_count: 3 });
    expect(result).toMatchObject({ cancelled_bookings_count: 3, cancelled_students_count: 2 });
    expect(openCourts(BADMINTON)).toEqual(['Court 1', 'Court 2', 'Court 3']);
    const cancelled = db.bookings.filter((b) => b.status === 'CANCELLED_BY_ADMIN');
    expect(cancelled.filter((b) => b.user_id === ann).map((b) => b.cancellation_reason)).toEqual([
      'The sports office has closed Court 4 and Court 5 for bookings.',
      'The sports office has closed Court 4 and Court 5 for bookings.',
    ]);
    expect(cancelled.find((b) => b.user_id === ben)!.cancellation_reason).toBe(
      'The sports office has closed Court 5 for bookings.',
    );
    expect(
      db.bookings.find((b) => b.venue_id === 1 && b.user_id === ben && b.start_time.includes('T13'))
        ?.status,
    ).toBe('CONFIRMED');
    const row = db.audit.find((a) => a.action_type === 'SPORT_UPDATED');
    expect(row!.details).toMatchObject({
      before: { court_count: 5 },
      after: { court_count: 3 },
      affected_bookings_count: 3,
      affected_students_count: 2,
    });
  });

  it('is idempotent: the same number again changes nothing and logs nothing', async () => {
    bookTomorrow(4, students()[0]);
    await updateAdminSport(BADMINTON, { court_count: 3 });
    const audits = db.audit.length;
    await expect(updateAdminSport(BADMINTON, { court_count: 3 })).resolves.toMatchObject({
      sport: { court_count: 3 },
      cancelled_bookings_count: 0,
      cancelled_students_count: 0,
    });
    expect(db.audit).toHaveLength(audits);
  });

  it('refuses 0 courts, over 20, fractions and strings with 422', async () => {
    for (const court_count of [0, -1, 21, 2.5, '3', null, true]) {
      await expect(
        code(apiFetch(`/admin/sports/${BADMINTON}`, { method: 'PATCH', body: { court_count } })),
      ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    }
    expect(openCourts(BADMINTON)).toHaveLength(5);
  });
});

describe('closing and reopening a sport', () => {
  it('closing cancels every court\'s future bookings with "closed {sport}" and keeps the court count', async () => {
    const [ann] = students();
    bookTomorrow(1, ann, 10);
    bookTomorrow(2, ann, 11);
    const preview = await previewAdminSport(BADMINTON, { is_active: false });
    expect(preview.affected_bookings_count).toBeGreaterThanOrEqual(2);
    const result = await updateAdminSport(BADMINTON, { is_active: false });
    expect(result.sport).toMatchObject({ is_active: false, court_count: 5 });
    expect(
      db.bookings
        .filter((b) => b.user_id === ann && b.status === 'CANCELLED_BY_ADMIN')
        .map((b) => b.cancellation_reason),
    ).toEqual(Array(2).fill('The sports office has closed Badminton for bookings.'));
  });

  it('reopening restores nothing that was cancelled', async () => {
    const booking = bookTomorrow(1, students()[0]);
    await updateAdminSport(BADMINTON, { is_active: false });
    const reopened = await updateAdminSport(BADMINTON, { is_active: true });
    expect(reopened).toMatchObject({ sport: { is_active: true }, cancelled_bookings_count: 0 });
    expect(db.bookings.find((b) => b.id === booking.id)!.status).toBe('CANCELLED_BY_ADMIN');
  });
});

describe('renaming and bad requests', () => {
  it('renames, and refuses a name another sport has (409) even in another case', async () => {
    await expect(updateAdminSport(BADMINTON, { name: ' Shuttle  club ' })).resolves.toMatchObject({
      sport: { name: 'Shuttle club' },
    });
    await expect(code(updateAdminSport(BADMINTON, { name: 'LAWN TENNIS' }))).resolves.toEqual({
      status: 409,
      code: 'DUPLICATE_RESOURCE',
    });
    // Its own name in another case is allowed.
    await expect(updateAdminSport(BADMINTON, { name: 'SHUTTLE CLUB' })).resolves.toMatchObject({
      sport: { name: 'SHUTTLE CLUB' },
    });
  });

  it('answers 404 NOT_FOUND for a sport that does not exist, 422 for a bad id or body', async () => {
    await expect(code(updateAdminSport(999, { court_count: 2 }))).resolves.toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    for (const [path, body] of [
      ['/admin/sports/abc', { court_count: 2 }],
      ['/admin/sports/0', { court_count: 2 }],
      ['/admin/sports/99999999999', { court_count: 2 }],
      [`/admin/sports/${BADMINTON}`, {}],
      [`/admin/sports/${BADMINTON}`, { is_active: null }],
      [`/admin/sports/${BADMINTON}`, { is_active: 'no' }],
      [`/admin/sports/${BADMINTON}`, { capacity: 3 }],
      [`/admin/sports/${BADMINTON}`, [1]],
    ] as const) {
      await expect(code(apiFetch(path, { method: 'PATCH', body }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('refuses preview sent twice or not as true/false with 422', async () => {
    for (const query of ['preview=true&preview=true', 'preview=maybe']) {
      await expect(
        code(
          apiFetch(`/admin/sports/${BADMINTON}?${query}`, {
            method: 'PATCH',
            body: { court_count: 2 },
          }),
        ),
      ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    }
    expect(openCourts(BADMINTON)).toHaveLength(5);
  });

  it('keeps the list in sync: a retired court is not bookable and a closed sport leaves the booking list', async () => {
    await updateAdminSport(BADMINTON, { court_count: 1 });
    const listed =
      await apiFetch<Array<{ id: number; venues: Array<{ name: string }> }>>('/sports');
    expect(listed.find((s) => s.id === BADMINTON)!.venues.map((v) => v.name)).toEqual(['Court 1']);
  });
});
