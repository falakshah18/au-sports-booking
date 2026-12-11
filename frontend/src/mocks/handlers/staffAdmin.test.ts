import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  addStaff,
  createBlock,
  createProgram,
  getHistory,
  listAdminSports,
  listBlocks,
  listStaff,
  previewBlock,
  previewVenueDeactivation,
  removeStaff,
  updateStaffRole,
  updateVenue,
} from '@/lib/api/endpoints';
import type { BlockInput } from '@/lib/api/types';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, newId, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('expected the request to fail');
}

/** Three future CONFIRMED spots on Badminton Court 3, the day after tomorrow, 10–11 AM. */
function seedFutureBookings() {
  const date = addDays(mockToday(), 2);
  for (const [i, userId] of ['u-p1', 'u-p2', 'u-p3'].entries()) {
    db.bookings.push({
      id: newId('b'),
      user_id: userId,
      venue_id: 3,
      sport_id: 1,
      booking_date: date,
      start_time: istDateTime(date, '10:00'),
      end_time: istDateTime(date, '11:00'),
      status: 'CONFIRMED',
      cancellation_reason: null,
      spot_no: i + 1,
      created_at: istDateTime(mockToday(), '09:00'),
      no_show_at: null,
      no_show_by_name: null,
    });
  }
  return date;
}

describe('blocks', () => {
  it('previews the clash, then cancels every overlapping spot', async () => {
    const date = seedFutureBookings();
    const input: BlockInput = {
      venue_ids: [3],
      start_time: '09:30',
      end_time: '11:00',
      reason: 'Team training',
      dates: [date],
    };
    const preview = await previewBlock(input);
    expect(preview.affected_bookings_count).toBe(3);
    expect(preview.affected_students_count).toBe(3);

    const rows = await createBlock(input);
    expect(rows).toHaveLength(1);
    expect(rows[0].cancelled_students_count).toBe(3);
    const cancelled = db.bookings.filter((b) => b.booking_date === date && b.venue_id === 3);
    expect(cancelled.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect(cancelled[0].cancellation_reason).toBe('Team training');
  });

  it('refuses a block that overlaps another block on the same court', async () => {
    const tomorrow = addDays(mockToday(), 1);
    // Tennis Court 1 is blocked 8 AM – 12 PM tomorrow in the seed.
    await expect(
      errorOf(
        createBlock({
          venue_ids: [7],
          start_time: '11:00',
          end_time: '13:00',
          reason: 'Coaching',
          dates: [tomorrow],
        }),
      ),
    ).resolves.toEqual({ status: 409, code: 'SLOT_UNAVAILABLE' });
  });

  it('caps a repeating block at max_block_series_days', async () => {
    const today = mockToday();
    await expect(
      errorOf(
        previewBlock({
          venue_ids: [1],
          start_time: '06:00',
          end_time: '07:00',
          reason: '',
          recurrence: { weekdays: [0], from_date: today, to_date: addDays(today, 400) },
        }),
      ),
    ).resolves.toEqual({ status: 400, code: 'INVALID_BLOCK_RANGE' });
  });

  it('is Super admin only (403 FORBIDDEN_ROLE for staff, 403 FORBIDDEN for students)', async () => {
    setPersonaId('reception_admin');
    await expect(errorOf(listBlocks())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    setPersonaId('student_approved');
    await expect(errorOf(listBlocks())).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});

describe('courts & spots', () => {
  it('counts what closing a court would cancel, and closing cancels it', async () => {
    const date = seedFutureBookings();
    const preview = await previewVenueDeactivation(3);
    expect(preview.affected_bookings_count).toBeGreaterThanOrEqual(3);
    // The preview saves nothing.
    expect(
      (await listAdminSports()).flatMap((s) => s.venues).find((v) => v.id === 3)!.is_active,
    ).toBe(true);

    const closed = await updateVenue(3, { is_active: false });
    expect(closed.is_active).toBe(false);
    const mine = db.bookings.filter((b) => b.venue_id === 3 && b.booking_date === date);
    expect(mine.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect((await previewVenueDeactivation(3)).affected_bookings_count).toBe(0);
    expect(db.audit[0].action_type).toBe('VENUE_UPDATED');
  });

  it('refuses duplicate programme names', async () => {
    await expect(errorOf(createProgram({ name: 'btech', duration_years: 4 }))).resolves.toEqual({
      status: 409,
      code: 'DUPLICATE_RESOURCE',
    });
  });
});

describe('staff & roles', () => {
  it('adds as View only by default and refuses duplicates', async () => {
    const added = await addStaff({ email: 'new.coach@ahduni.edu.in' });
    expect(added.role).toBe('view_only');
    expect(added.full_name).toBeNull();
    await expect(errorOf(addStaff({ email: 'new.coach@ahduni.edu.in' }))).resolves.toEqual({
      status: 409,
      code: 'ALREADY_STAFF',
    });
    await expect(errorOf(addStaff({ email: 'someone@gmail.com' }))).resolves.toEqual({
      status: 403,
      code: 'DOMAIN_RESTRICTED',
    });
  });

  it('protects the last Super admin', async () => {
    await expect(errorOf(updateStaffRole('u-sonia', { role: 'view_only' }))).resolves.toEqual({
      status: 409,
      code: 'LAST_SUPER_ADMIN',
    });
    await expect(errorOf(removeStaff('u-sonia'))).resolves.toEqual({
      status: 409,
      code: 'LAST_SUPER_ADMIN',
    });
    await updateStaffRole('u-ravi', { role: 'super_admin' });
    await updateStaffRole('u-sonia', { role: 'reception_admin' });
    const staff = await listStaff().catch(() => null);
    // Sonia is no longer a Super admin, so she can't list staff any more.
    expect(staff).toBeNull();
  });
});

describe('history', () => {
  it('filters by several statuses and summarises one student', async () => {
    const page = await getHistory({ status: ['CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN'] });
    expect(page.items.length).toBeGreaterThan(0);
    expect(
      page.items.every(
        (r) => r.status === 'CANCELLED_BY_USER' || r.status === 'CANCELLED_BY_ADMIN',
      ),
    ).toBe(true);
    const mine = await getHistory({ user_id: 'u-student-approved' });
    const rows = db.bookings.filter((b) => b.user_id === 'u-student-approved');
    expect(mine.user_summary).toEqual({
      bookings: rows.filter((b) => b.status === 'CONFIRMED' || b.status === 'NO_SHOW').length,
      cancellations: rows.filter((b) => b.status.startsWith('CANCELLED')).length,
      no_shows: rows.filter((b) => b.status === 'NO_SHOW').length,
    });
  });
});
