import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  acceptTerms,
  addStaff,
  createBlock,
  deleteBlock,
  getAdminSettings,
  getHistory,
  getMe,
  listBlocks,
  listStaff,
  previewBlock,
  previewBlockUpdate,
  removeStaff,
  updateAdminSettings,
  updateBlock,
  updateStaffRole,
} from '@/lib/api/endpoints';
import { TERMS_MAX_LENGTH } from '@/lib/constants';
import type { BlockInput, Me } from '@/lib/api/types';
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

/**
 * Three future whole-court bookings on Badminton Court 3, the day after tomorrow: 9–10 AM (u-p1),
 * 10–11 AM (u-p2) and 11 AM–12 PM (u-p3). One booking per court and time (capacity 1).
 */
function seedFutureBookings() {
  const date = addDays(mockToday(), 2);
  for (const [userId, start, end] of [
    ['u-p1', '09:00', '10:00'],
    ['u-p2', '10:00', '11:00'],
    ['u-p3', '11:00', '12:00'],
  ] as const) {
    db.bookings.push({
      id: newId('b'),
      user_id: userId,
      venue_id: 3,
      sport_id: 1,
      booking_date: date,
      start_time: istDateTime(date, start),
      end_time: istDateTime(date, end),
      status: 'CONFIRMED',
      cancellation_reason: null,
      spot_no: 1,
      created_at: istDateTime(mockToday(), '09:00'),
    });
  }
  return date;
}

/** The seeded bookings on Court 3 that day, by user. */
const seeded = (date: string, userId: string) =>
  db.bookings.find((b) => b.booking_date === date && b.venue_id === 3 && b.user_id === userId)!;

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
    const blocksBefore = db.blocks.length;
    const preview = await previewBlock(input);
    expect(preview.affected_bookings_count).toBe(2);
    expect(preview.affected_students_count).toBe(2);
    expect(preview).toMatchObject({ can_create: true, block_conflicts: [] });
    // The preview is read-only.
    expect(db.blocks).toHaveLength(blocksBefore);
    expect(
      db.bookings.filter((b) => b.booking_date === date && b.status === 'CONFIRMED'),
    ).toHaveLength(3);

    const rows = await createBlock(input);
    expect(rows).toHaveLength(1);
    expect(rows[0].cancelled_students_count).toBe(2);
    for (const userId of ['u-p1', 'u-p2']) {
      expect(seeded(date, userId).status).toBe('CANCELLED_BY_ADMIN');
      expect(seeded(date, userId).cancellation_reason).toBe('Team training');
    }
    // 11 AM is outside the block and stays booked.
    expect(seeded(date, 'u-p3').status).toBe('CONFIRMED');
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

  it('reports overlapping blocks in the create preview (can_create false)', async () => {
    const tomorrow = addDays(mockToday(), 1);
    const preview = await previewBlock({
      venue_ids: [7],
      start_time: '11:00',
      end_time: '13:00',
      reason: '',
      dates: [tomorrow],
    });
    expect(preview.can_create).toBe(false);
    expect(preview.block_conflicts).toHaveLength(1);
    expect(preview.block_conflicts[0]).toMatchObject({
      venue_id: 7,
      block_date: tomorrow,
      reason: 'Inter-college tournament',
    });
  });

  it('previews an edit with confirm=false (nothing saved), then saves with confirm=true', async () => {
    const date = seedFutureBookings();
    const blockOnCourt3 = await createBlock({
      venue_ids: [3],
      start_time: '07:00',
      end_time: '08:00',
      reason: 'Early drills',
      dates: [date],
    });
    const id = blockOnCourt3[0].id;
    const preview = await previewBlockUpdate(id, { start_time: '08:00', end_time: '10:30' });
    expect(preview).toMatchObject({
      can_update: true,
      block_conflicts: [],
      affected_bookings_count: 2,
      affected_students_count: 2,
    });
    // Nothing changed yet.
    expect(db.blocks.find((b) => b.id === id)?.end_time).toBe(istDateTime(date, '08:00'));
    expect(
      db.bookings.filter((b) => b.booking_date === date && b.status === 'CONFIRMED'),
    ).toHaveLength(3);

    await updateBlock(id, { start_time: '08:00', end_time: '10:30' });
    expect(db.blocks.find((b) => b.id === id)?.end_time).toBe(istDateTime(date, '10:30'));
    for (const userId of ['u-p1', 'u-p2']) {
      expect(seeded(date, userId).status).toBe('CANCELLED_BY_ADMIN');
      expect(seeded(date, userId).cancellation_reason).toBe('Early drills');
    }
    expect(seeded(date, 'u-p3').status).toBe('CONFIRMED');
  });

  it('reports block_conflicts and can_update=false when an edit would overlap another block', async () => {
    const tomorrow = addDays(mockToday(), 1);
    const [mine] = await createBlock({
      venue_ids: [7],
      start_time: '13:00',
      end_time: '14:00',
      reason: 'Coaching',
      dates: [tomorrow],
    });
    const preview = await previewBlockUpdate(mine.id, { start_time: '11:00', end_time: '14:00' });
    expect(preview.can_update).toBe(false);
    expect(preview.block_conflicts.map((c) => c.reason)).toEqual(['Inter-college tournament']);
    expect(db.blocks.find((b) => b.id === mine.id)?.start_time).toBe(
      istDateTime(tomorrow, '13:00'),
    );
    await expect(
      errorOf(updateBlock(mine.id, { start_time: '11:00', end_time: '14:00' })),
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

  it('allows Admins to list, preview, create, edit and delete blocks; denies students', async () => {
    setPersonaId('admin');
    expect((await listBlocks()).length).toBeGreaterThan(0);

    const date = seedFutureBookings();
    const input: BlockInput = {
      venue_ids: [3],
      start_time: '09:30',
      end_time: '11:00',
      reason: 'Team practice',
      dates: [date],
    };
    const preview = await previewBlock(input);
    expect(preview).toMatchObject({
      can_create: true,
      affected_bookings_count: 2,
      affected_students_count: 2,
    });

    const [created] = await createBlock(input);
    expect(created.cancelled_students_count).toBe(2);

    const editPreview = await previewBlockUpdate(created.id, { reason: 'Varsity practice' });
    expect(editPreview).toMatchObject({ can_update: true });

    const [updated] = await updateBlock(created.id, { reason: 'Varsity practice' });
    expect(updated.reason).toBe('Varsity practice');

    await deleteBlock(created.id);
    expect(db.blocks.some((b) => b.id === created.id)).toBe(false);

    setPersonaId('student_approved');
    await expect(errorOf(listBlocks())).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
    await expect(errorOf(createBlock(input))).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});

describe('booking rules', () => {
  it('records the full operating hours and effective_at when hours change', async () => {
    await updateAdminSettings({ closing_time: '21:00' });
    const entry = db.audit[0];
    expect(entry.action_type).toBe('SETTINGS_UPDATED');
    expect(entry.details.before).toMatchObject({ opening_time: '08:00', closing_time: '20:00' });
    expect(entry.details.after).toMatchObject({ opening_time: '08:00', closing_time: '21:00' });
    expect(typeof entry.details.effective_at).toBe('string');
  });

  it('keeps a verification period: 1 to 60 months, never empty (ADR-012)', async () => {
    expect(db.settings.verification_validity_months).toBe(6);
    await expect(
      errorOf(updateAdminSettings({ verification_validity_months: null as unknown as number })),
    ).resolves.toEqual({ status: 400, code: 'INVALID_SETTINGS' });
    await expect(
      errorOf(updateAdminSettings({ verification_validity_months: 0 })),
    ).resolves.toEqual({ status: 400, code: 'INVALID_SETTINGS' });
    const saved = await updateAdminSettings({ verification_validity_months: 12 });
    expect(saved.verification_validity_months).toBe(12);
  });

  it.each([
    ['1', 1],
    ['60', 60],
  ])('accepts a verification period of %s months', async (_l, months) => {
    const saved = await updateAdminSettings({ verification_validity_months: months });
    expect(saved.verification_validity_months).toBe(months);
  });

  it.each([
    ['61', 61],
    ['negative', -6],
    ['a float', 6.5],
    ['a numeric string', '6'],
    ['huge', 1e12],
    ['NaN as a string', 'NaN'],
    ['a boolean', true],
  ])('refuses a verification period that is %s and keeps 6', async (_l, months) => {
    await expect(
      errorOf(updateAdminSettings({ verification_validity_months: months as number })),
    ).resolves.toEqual({ status: 400, code: 'INVALID_SETTINGS' });
    expect(db.settings.verification_validity_months).toBe(6);
  });

  it('has no no-show or ID-approver settings any more', async () => {
    const settings = await getAdminSettings();
    expect(settings).not.toHaveProperty('no_show_after_mins');
    expect(settings).not.toHaveProperty('id_approver_roles');
    expect(typeof settings.terms_text).toBe('string');
  });

  it('is for Super admins only: an Admin gets 403 FORBIDDEN_ROLE (manage_setup)', async () => {
    setPersonaId('admin');
    await expect(errorOf(getAdminSettings())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    await expect(errorOf(updateAdminSettings({ terms_text: 'Hacked' }))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    expect(db.settings.terms_text).not.toBe('Hacked');
  });
});

describe('booking rules: terms and conditions', () => {
  it.each([
    ['empty', ''],
    ['only spaces and new lines', '  \n\n  '],
    ['null', null],
    ['a number', 42],
  ])(
    'refuses terms that are %s (400 INVALID_SETTINGS) and keeps the old ones',
    async (_l, text) => {
      const before = db.settings.terms_text;
      await expect(
        errorOf(updateAdminSettings({ terms_text: text as unknown as string })),
      ).resolves.toEqual({ status: 400, code: 'INVALID_SETTINGS' });
      expect(db.settings.terms_text).toBe(before);
    },
  );

  it(`refuses terms longer than ${TERMS_MAX_LENGTH} characters, accepts exactly that many`, async () => {
    await expect(
      errorOf(updateAdminSettings({ terms_text: 'a'.repeat(TERMS_MAX_LENGTH + 1) })),
    ).resolves.toEqual({ status: 400, code: 'INVALID_SETTINGS' });
    const saved = await updateAdminSettings({ terms_text: 'a'.repeat(TERMS_MAX_LENGTH) });
    expect(saved.terms_text).toHaveLength(TERMS_MAX_LENGTH);
  });

  it('saving new terms shows the new text; acceptance resets only on approval or renewal', async () => {
    setPersonaId('student_approved');
    expect(((await getMe()) as Me).must_accept_terms).toBe(false);

    setPersonaId('super_admin');
    const saved = await updateAdminSettings({ terms_text: 'New rule: book for your group only.' });
    expect(saved.terms_text).toBe('New rule: book for your group only.');
    expect(db.audit[0].details).toMatchObject({
      after: { terms_text: 'New rule: book for your group only.' },
    });
    setPersonaId('student_approved');
    const me = (await getMe()) as Me;
    expect(me.must_accept_terms).toBe(false);
    expect(me.settings.terms_text).toBe('New rule: book for your group only.');

    // A just-approved student reads the new text on the terms screen.
    setPersonaId('student_terms');
    const fresh = (await getMe()) as Me;
    expect(fresh.must_accept_terms).toBe(true);
    expect(fresh.settings.terms_text).toBe('New rule: book for your group only.');
    expect((await acceptTerms()).must_accept_terms).toBe(false);
  });

  it('saving the same terms again (or other rules) does not ask students again', async () => {
    await updateAdminSettings({ terms_text: db.settings.terms_text });
    await updateAdminSettings({ advance_booking_days: 2 });
    setPersonaId('student_approved');
    expect(((await getMe()) as Me).must_accept_terms).toBe(false);
  });
});

describe('staff & roles', () => {
  it('adds as Admin by default and refuses duplicates', async () => {
    const added = await addStaff({ email: 'new.coach@ahduni.edu.in' });
    expect(added.role).toBe('admin');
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

  it('refuses the removed roles', async () => {
    for (const role of ['view_only', 'reception_admin']) {
      await expect(
        errorOf(addStaff({ email: 'x.y@ahduni.edu.in', role: role as never })),
      ).resolves.toMatchObject({ status: 422 });
      await expect(
        errorOf(updateStaffRole('u-ravi', { role: role as never })),
      ).resolves.toMatchObject({ status: 422 });
    }
    expect(db.users.find((u) => u.id === 'u-ravi')?.role).toBe('admin');
  });

  it('lists only Super admins and Admins, Super admins first', async () => {
    const staff = await listStaff();
    expect(staff.map((m) => m.role)).toEqual(['super_admin', 'admin', 'admin', 'admin']);
    expect(staff[0].full_name).toBe('Sonia Mehta');
  });

  it('protects the last Super admin', async () => {
    await expect(errorOf(updateStaffRole('u-sonia', { role: 'admin' }))).resolves.toEqual({
      status: 409,
      code: 'LAST_SUPER_ADMIN',
    });
    await expect(errorOf(removeStaff('u-sonia'))).resolves.toEqual({
      status: 409,
      code: 'LAST_SUPER_ADMIN',
    });
    await updateStaffRole('u-ravi', { role: 'super_admin' });
    await updateStaffRole('u-sonia', { role: 'admin' });
    // Sonia is an Admin now: she still manages staff, but not the booking rules.
    expect((await listStaff()).length).toBeGreaterThan(0);
    await expect(errorOf(getAdminSettings())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
  });
});

describe('staff & roles: an Admin manages Admins only', () => {
  beforeEach(() => setPersonaId('admin')); // Ravi Kumar

  const forbidden = { status: 403, code: 'FORBIDDEN_ROLE' };

  it('cannot add a Super admin', async () => {
    await expect(
      errorOf(addStaff({ email: 'boss@ahduni.edu.in', role: 'super_admin' })),
    ).resolves.toEqual(forbidden);
    expect(db.users.some((u) => u.email === 'boss@ahduni.edu.in')).toBe(false);
  });

  it('cannot make anyone a Super admin, themselves included', async () => {
    for (const id of ['u-pooja', 'u-ravi', 'u-kunal']) {
      await expect(errorOf(updateStaffRole(id, { role: 'super_admin' }))).resolves.toEqual(
        forbidden,
      );
      expect(db.users.find((u) => u.id === id)?.role).toBe('admin');
    }
  });

  it('cannot change or remove a Super admin', async () => {
    await expect(errorOf(updateStaffRole('u-sonia', { role: 'admin' }))).resolves.toEqual(
      forbidden,
    );
    await expect(errorOf(updateStaffRole('u-sonia', { role: 'super_admin' }))).resolves.toEqual(
      forbidden,
    );
    await expect(errorOf(removeStaff('u-sonia'))).resolves.toEqual(forbidden);
    expect(db.users.find((u) => u.id === 'u-sonia')?.role).toBe('super_admin');
  });

  it('can add an Admin (by default or by name) and remove one', async () => {
    const byDefault = await addStaff({ email: 'desk.one@ahduni.edu.in' });
    expect(byDefault.role).toBe('admin');
    const named = await addStaff({ email: 'desk.two@ahduni.edu.in', role: 'admin' });
    expect(named.role).toBe('admin');
    expect(db.audit[0]).toMatchObject({ action_type: 'STAFF_ADDED', actor_id: 'u-ravi' });

    // Never signed in: the invitation is deleted.
    await removeStaff(named.id);
    expect(db.users.some((u) => u.id === named.id)).toBe(false);
    // Signed in before: back to a student account.
    await removeStaff('u-pooja');
    expect(db.users.find((u) => u.id === 'u-pooja')?.role).toBe('student');
    expect(db.audit[0]).toMatchObject({ action_type: 'STAFF_REMOVED', actor_id: 'u-ravi' });
  });

  it('keeping an Admin as Admin is allowed (no change)', async () => {
    const same = await updateStaffRole('u-pooja', { role: 'admin' });
    expect(same.role).toBe('admin');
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
      bookings: rows.filter((b) => b.status === 'CONFIRMED').length,
      cancellations: rows.filter((b) => b.status.startsWith('CANCELLED')).length,
    });
  });
});
