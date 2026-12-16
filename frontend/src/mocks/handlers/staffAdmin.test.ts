import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  addStaff,
  createBlock,
  deleteBlock,
  createProgram,
  createVenue,
  getAnalytics,
  getAuditLogs,
  getEmailOutboxSummary,
  getHistory,
  listEmailOutbox,
  retryEmail,
  listAdminSports,
  listBlocks,
  listStaff,
  previewBlock,
  previewBlockUpdate,
  previewVenueDeactivation,
  removeStaff,
  updateAdminSettings,
  updateBlock,
  updateProgram,
  updateSport,
  updateStaffRole,
  updateVenue,
} from '@/lib/api/endpoints';
import type { BlockInput } from '@/lib/api/types';
import { addDays, istDateTime } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, newId, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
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
    const blocksBefore = db.blocks.length;
    const preview = await previewBlock(input);
    expect(preview.affected_bookings_count).toBe(3);
    expect(preview.affected_students_count).toBe(3);
    expect(preview).toMatchObject({ can_create: true, block_conflicts: [] });
    // The preview is read-only.
    expect(db.blocks).toHaveLength(blocksBefore);
    expect(
      db.bookings.filter((b) => b.booking_date === date && b.status === 'CONFIRMED'),
    ).toHaveLength(3);

    const created = await createBlock(input);
    expect(created).toMatchObject({ blocks_created: 1, affected_students_count: 3 });
    expect((await listBlocks()).find((b) => b.id === created.block_ids[0])?.students_notified).toBe(
      3,
    );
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

  it('reports overlapping blocks in the create preview (can_create false)', async () => {
    const tomorrow = addDays(mockToday(), 1);
    const preview = await previewBlock({
      venue_ids: [7],
      start_time: '11:00',
      end_time: '13:00',
      reason: 'Coaching',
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
    const id = blockOnCourt3.block_ids[0];
    const preview = await previewBlockUpdate(id, { start_time: '08:00', end_time: '10:30' });
    expect(preview).toMatchObject({
      can_update: true,
      block_conflicts: [],
      affected_bookings_count: 3,
      affected_students_count: 3,
    });
    // Nothing changed yet.
    expect(db.blocks.find((b) => b.id === id)?.end_time).toBe(istDateTime(date, '08:00'));
    expect(
      db.bookings.filter((b) => b.booking_date === date && b.status === 'CONFIRMED'),
    ).toHaveLength(3);

    await updateBlock(id, { start_time: '08:00', end_time: '10:30' });
    expect(db.blocks.find((b) => b.id === id)?.end_time).toBe(istDateTime(date, '10:30'));
    const cancelled = db.bookings.filter((b) => b.booking_date === date && b.venue_id === 3);
    expect(cancelled.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect(cancelled[0].cancellation_reason).toBe('Early drills');
  });

  it('reports block_conflicts and can_update=false when an edit would overlap another block', async () => {
    const tomorrow = addDays(mockToday(), 1);
    const {
      block_ids: [mineId],
    } = await createBlock({
      venue_ids: [7],
      start_time: '13:00',
      end_time: '14:00',
      reason: 'Coaching',
      dates: [tomorrow],
    });
    const preview = await previewBlockUpdate(mineId, { start_time: '11:00', end_time: '14:00' });
    expect(preview.can_update).toBe(false);
    expect(preview.block_conflicts.map((c) => c.reason)).toEqual(['Inter-college tournament']);
    expect(db.blocks.find((b) => b.id === mineId)?.start_time).toBe(istDateTime(tomorrow, '13:00'));
    await expect(
      errorOf(updateBlock(mineId, { start_time: '11:00', end_time: '14:00' })),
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
          reason: 'Early drills',
          recurrence: { weekdays: [0], from_date: today, to_date: addDays(today, 400) },
        }),
      ),
    ).resolves.toEqual({ status: 400, code: 'INVALID_BLOCK_RANGE' });
  });

  it('allows Reception admins to list, preview, create, edit and delete blocks; denies View only and students', async () => {
    setPersonaId('reception_admin');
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
      affected_bookings_count: 3,
      affected_students_count: 3,
    });

    const created = await createBlock(input);
    const createdId = created.block_ids[0];
    expect(created.affected_students_count).toBe(3);

    const editPreview = await previewBlockUpdate(createdId, { reason: 'Varsity practice' });
    expect(editPreview).toMatchObject({ can_update: true });

    await updateBlock(createdId, { reason: 'Varsity practice' });
    expect(db.blocks.find((b) => b.id === createdId)?.reason).toBe('Varsity practice');

    await expect(deleteBlock(createdId)).resolves.toEqual({ deleted_count: 1 });
    expect(db.blocks.some((b) => b.id === createdId)).toBe(false);

    setPersonaId('view_only');
    await expect(errorOf(listBlocks())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    await expect(errorOf(createBlock(input))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });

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
    expect(closed.venue.is_active).toBe(false);
    const mine = db.bookings.filter((b) => b.venue_id === 3 && b.booking_date === date);
    expect(mine.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect((await previewVenueDeactivation(3)).affected_bookings_count).toBe(0);
    expect(db.audit[0].action_type).toBe('VENUE_UPDATED');
  });

  it('closing a sport cancels its bookings with a reason naming the closure', async () => {
    const date = seedFutureBookings();
    await updateSport(1, { is_active: false });
    const cancelled = db.bookings.filter((b) => b.booking_date === date && b.venue_id === 3);
    expect(cancelled.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect(cancelled[0].cancellation_reason).toBe(
      'The sports office has closed Badminton for bookings.',
    );
  });

  it('refuses a court under an inactive sport with 409 SPORT_INACTIVE', async () => {
    await updateSport(3, { is_active: false });
    await expect(
      errorOf(createVenue({ sport_id: 3, name: 'Court 2', capacity: 1 })),
    ).resolves.toEqual({ status: 409, code: 'SPORT_INACTIVE' });
  });

  it('answers PATCH /admin/settings with the saved settings and warnings, like the API', async () => {
    const result = await updateAdminSettings({ advance_booking_days: 1 });
    expect(Object.keys(result).sort()).toEqual(['settings', 'warnings']);
    expect(result.settings.advance_booking_days).toBe(1);
    expect(result.warnings).toEqual([]);
  });

  it('adds a court sent without a capacity as a whole court (#152)', async () => {
    const added = await createVenue({ sport_id: 3, name: 'Court 2' });
    expect(added).toMatchObject({ sport_id: 3, name: 'Court 2', capacity: 1, is_active: true });
    expect(db.venues.find((v) => v.id === added.id)?.capacity).toBe(1);
    expect(db.audit[0]).toMatchObject({ action_type: 'VENUE_CREATED' });
    expect(db.audit[0].summary).toMatch(/\(whole court\)\.$/);
    expect(db.audit[0].details.after).toMatchObject({ capacity: 1 });
  });

  it('refuses a court capacity that is not a whole number of 1 or more', async () => {
    for (const capacity of [0, -1, 1.5]) {
      await expect(
        errorOf(createVenue({ sport_id: 3, name: `Court ${capacity}`, capacity })),
      ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    }
    expect(db.venues.filter((v) => v.sport_id === 3)).toHaveLength(1);
  });

  it('keeps a court whole when a rename sends no capacity', async () => {
    const renamed = await updateVenue(7, { name: 'Centre Court' });
    expect(renamed.venue).toMatchObject({ name: 'Centre Court', capacity: 1 });
  });

  it('records the full operating hours and effective_at when hours change', async () => {
    await updateAdminSettings({ closing_time: '22:00' });
    const entry = db.audit[0];
    expect(entry.action_type).toBe('SETTINGS_UPDATED');
    expect(entry.details.before).toMatchObject({ opening_time: '08:00', closing_time: '21:00' });
    expect(entry.details.after).toMatchObject({ opening_time: '08:00', closing_time: '22:00' });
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
    expect(saved.settings.verification_validity_months).toBe(12);
  });

  it('adds a programme by name only', async () => {
    const added = await createProgram({ name: 'BDes' });
    expect(added).toEqual({
      id: expect.any(Number) as number,
      name: 'BDes',
      is_active: true,
      students_count: 0,
    });
    expect(db.audit[0].details.after).toEqual({ name: 'BDes', is_active: true });
  });

  it.each([
    ['1', 1],
    ['60', 60],
  ])('accepts a verification period of %s months', async (_l, months) => {
    const saved = await updateAdminSettings({ verification_validity_months: months });
    expect(saved.settings.verification_validity_months).toBe(months);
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

  it('stores a programme name trimmed, and audits only what changed', async () => {
    const added = await createProgram({ name: 'BDes' });
    const renamed = await updateProgram(added.id, { name: ' B.Des ' });
    expect(renamed).toEqual({ id: added.id, name: 'B.Des', is_active: true, students_count: 0 });
    expect(db.audit[0].details).toEqual({ before: { name: 'BDes' }, after: { name: 'B.Des' } });
    // A programme length (removed by ADR-012) is an unknown field: 422, nothing saved.
    await expect(
      errorOf(updateProgram(added.id, { name: 'BD', length_years: 5 } as never)),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.programs.find((p) => p.id === added.id)!.name).toBe('B.Des');
  });

  it.each([
    ['a number', 123],
    ['null', null],
    ['an array', ['BDes']],
    ['an object', { name: 'BDes' }],
  ])('refuses a programme name that is %s with 422 (never a 500)', async (_l, name) => {
    await expect(errorOf(createProgram({ name } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    await expect(errorOf(updateProgram(1, { name } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(db.programs.find((p) => p.id === 1)!.name).toBe('BTech');
  });

  it.each([
    ['a string', 'false'],
    ['a number', 0],
    ['null', null],
  ])('refuses is_active that is %s with 422 and stores nothing', async (_l, isActive) => {
    await expect(errorOf(updateProgram(1, { is_active: isActive } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    await expect(
      errorOf(createProgram({ name: 'BDes', is_active: isActive } as never)),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.programs.find((p) => p.id === 1)!.is_active).toBe(true);
    expect(db.programs.some((p) => p.name === 'BDes')).toBe(false);
  });

  it('refuses duplicate programme names', async () => {
    await expect(errorOf(createProgram({ name: 'btech' }))).resolves.toEqual({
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
  it('filters by the cancelled status and summarises one student', async () => {
    const page = await getHistory({ status: 'CANCELLED' });
    expect(page.items.length).toBeGreaterThan(0);
    expect(
      page.items.every(
        (r) => r.status === 'CANCELLED_BY_USER' || r.status === 'CANCELLED_BY_ADMIN',
      ),
    ).toBe(true);
    const mine = await getHistory({
      user_id: 'u-student-approved',
      from_date: '2000-01-01',
      to_date: '2100-12-31',
    });
    const rows = db.bookings.filter((b) => b.user_id === 'u-student-approved');
    const now = mockNow().getTime();
    // As the API (#70): every matching booking, of which played / cancelled / no-shows.
    expect(mine.user_summary).toEqual({
      bookings: rows.length,
      played: rows.filter((b) => b.status === 'CONFIRMED' && Date.parse(b.end_time) <= now).length,
      cancellations: rows.filter((b) => b.status.startsWith('CANCELLED')).length,
      no_shows: rows.filter((b) => b.status === 'NO_SHOW').length,
    });
  });
});

/* The mocks answer like the real APIs (#233 history, #71 Activity log, #234 email problems, #73). */
describe('reports mocks follow the real contracts', () => {
  it('history: no dates = the last 30 days, a reversed range is a 422, statuses repeat', async () => {
    const old = { ...db.bookings[0], id: 'b-old', booking_date: addDays(mockToday(), -45) };
    db.bookings.push(old);
    const page = await getHistory({ page_size: 100 });
    expect(page.items.some((r) => r.booking_id === 'b-old')).toBe(false);
    expect(page.user_summary ?? null).toBeNull();
    expect(await errorOf(getHistory({ from_date: '2026-12-11', to_date: '2026-12-01' }))).toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    const both = await getHistory({
      status: ['NO_SHOW', 'CANCELLED_BY_USER'],
      from_date: '2026-11-01',
      to_date: mockToday(),
      page_size: 100,
    });
    expect(both.items.length).toBeGreaterThan(0);
    expect(
      both.items.every((r) => r.status === 'NO_SHOW' || r.status === 'CANCELLED_BY_USER'),
    ).toBe(true);
  });

  it('history CSV: the real columns, in order, with a BOM and the real filename', async () => {
    const response = await fetch(`/api/v1/admin/bookings/history?format=csv&from_date=2026-12-01`, {
      credentials: 'include',
    });
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="au-sports-history_2026-12-01_end.csv"',
    );
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    // UTF-8 BOM, so Excel opens non-English names correctly (text() would strip it).
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await response.text();
    expect(text.replace(/^\ufeff/, '').split('\r\n')[0]).toBe(
      'Booking ID,Date,Start,End,Sport,Court,Student name,Student email,Programme,Admission year,Status,What happened,Spot,Cancellation reason,No-show marked at,No-show marked by,Booked at',
    );
  });

  it('audit log: real item fields, the stored role first (G32), several kinds at once (G33)', async () => {
    db.audit[0] = { ...db.audit[0], actor_id: 'u-sonia', actor_role: 'reception_admin' };
    const page = await getAuditLogs({ page_size: 100 });
    const first = page.items.find((i) => i.id === db.audit[0].id)!;
    expect(first.actor_role).toBe('reception_admin');
    const other = page.items.find((i) => i.actor_id === 'u-ravi')!;
    expect(typeof other.actor_email).toBe('string');
    expect(other.actor_role).toBe('reception_admin');
    expect(typeof other.target_label).toBe('string');
    const two = await getAuditLogs({ action_type: ['BLOCK_CREATED', 'ID_APPROVED'] });
    expect(two.items.length).toBeGreaterThan(0);
    expect(
      two.items.every((i) => i.action_type === 'BLOCK_CREATED' || i.action_type === 'ID_APPROVED'),
    ).toBe(true);
  });

  it('audit log: refuses what the API refuses (422)', async () => {
    const bad = { status: 422, code: 'VALIDATION_ERROR' };
    expect(await errorOf(getAuditLogs({ from_date: '2026-12-11', to_date: '2026-12-01' }))).toEqual(
      bad,
    );
    expect(await errorOf(getAuditLogs({ action_type: ['NOT_A_THING'] }))).toEqual(bad);
    expect(await errorOf(getAuditLogs({ q: 'a' }))).toEqual(bad);
    expect(await errorOf(getAuditLogs({ q: 'a'.repeat(101) }))).toEqual(bad);
    expect(await errorOf(getAuditLogs({ page_size: 101 }))).toEqual(bad);
  });

  it('audit log: q is a case-insensitive literal search of names and labels', async () => {
    const page = await getAuditLogs({ q: 'rAvI' });
    expect(page.items.length).toBeGreaterThan(0);
    expect(
      page.items.every((i) =>
        `${i.actor_name} ${i.actor_email} ${i.target_label}`.toLowerCase().includes('ravi'),
      ),
    ).toBe(true);
    expect((await getAuditLogs({ q: '%_' })).total).toBe(0);
  });

  it('analytics: the #73 shape, both dates, at most 366 days', async () => {
    const data = await getAnalytics({ from_date: '2026-01-01', to_date: mockToday() });
    expect(Object.keys(data).sort()).toEqual(
      [
        'active_users',
        'by_court',
        'by_hour',
        'by_weekday',
        'from_date',
        'low_usage_hours',
        'monthly',
        'new_users',
        'peak_hours',
        'pending_approvals_count',
        'to_date',
        'totals',
        'utilization_pct',
      ].sort(),
    );
    expect(data.monthly.map((m) => m.month)).toHaveLength(12);
    expect(typeof data.by_court[0].venue_name).toBe('string');
    expect(typeof data.by_court[0].sport_name).toBe('string');
    expect(typeof data.by_court[0].capacity).toBe('number');
    const bad = { status: 422, code: 'VALIDATION_ERROR' };
    expect(await errorOf(getAnalytics({ from_date: '2025-01-01', to_date: '2026-12-11' }))).toEqual(
      bad,
    );
    expect(await errorOf(getAnalytics({ from_date: '2026-12-11', to_date: '2026-12-01' }))).toEqual(
      bad,
    );
  });

  it('analytics answers like the real GET /admin/analytics (#73, #266)', async () => {
    const hours = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => from + i);
    // by_hour: every opening hour (08:00-21:00 here) plus any booked hour, zeros included, in order.
    const year = await getAnalytics({ from_date: '2026-01-01', to_date: mockToday() });
    const listed = year.by_hour.map((h) => h.hour);
    expect(listed).toEqual([...listed].sort((a, b) => a - b));
    expect(listed).toEqual(expect.arrayContaining(hours(8, 21)));
    const count = new Map(year.by_hour.map((h) => [h.hour, h.bookings]));
    const byFewest = [...listed].sort((a, b) => count.get(a)! - count.get(b)! || a - b);
    expect(year.low_usage_hours).toEqual(byFewest.slice(0, 3));

    // A day with no bookings: the opening hours as zeros, no peak or quiet hours, and the whole
    // day open on every open court (future days count too).
    const empty = await getAnalytics({ from_date: '2027-03-01', to_date: '2027-03-01' });
    expect(empty.by_hour).toEqual(hours(8, 21).map((hour) => ({ hour, bookings: 0 })));
    expect(empty.peak_hours).toEqual([]);
    expect(empty.low_usage_hours).toEqual([]);
    const openCourts = db.venues.filter(
      (v) => v.is_active && db.sports.find((s) => s.id === v.sport_id)?.is_active,
    );
    expect(empty.by_court.map((c) => c.venue_id).sort()).toEqual(
      openCourts.map((v) => v.id).sort(),
    );
    for (const court of empty.by_court) {
      expect(court.available_minutes).toBe(court.capacity * 780); // 08:00-21:00
    }

    // A closed court is listed only when it had bookings in the range.
    const closed = openCourts[0];
    closed.is_active = false;
    const afterClose = await getAnalytics({ from_date: '2027-03-01', to_date: '2027-03-01' });
    expect(afterClose.by_court.map((c) => c.venue_id)).not.toContain(closed.id);

    // The real API's validation sentences.
    const message = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        return isApiError(error) ? error.message : String(error);
      }
      return null;
    };
    expect(await message(getAnalytics({ from_date: '2026-12-11', to_date: '2026-12-01' }))).toBe(
      'from_date must be on or before to_date.',
    );
    expect(await message(getAnalytics({ from_date: '2025-12-10', to_date: '2026-12-11' }))).toBe(
      'The range can be at most 366 days.',
    );
  });

  it('email problems: Super admins only, retry needs manage_setup, never a body', async () => {
    db.emailOutbox = [
      {
        id: 'e-1',
        to_email: 'aarav@ahduni.edu.in',
        template: 'VERIFICATION_APPROVED',
        status: 'FAILED',
        attempts: 5,
        last_error_summary: "Couldn't reach the mail server",
        created_at: istDateTime(mockToday(), '09:00'),
        sent_at: null,
        next_attempt_at: istDateTime(mockToday(), '09:00'),
      },
    ];
    const list = await listEmailOutbox({ status: 'FAILED' });
    expect(Object.keys(list.items[0]).sort()).toEqual(
      [
        'attempts',
        'created_at',
        'id',
        'last_error_summary',
        'next_attempt_at',
        'sent_at',
        'status',
        'template',
        'to_email',
      ].sort(),
    );
    expect(await errorOf(retryEmail('nope'))).toEqual({ status: 404, code: 'NOT_FOUND' });
    setPersonaId('reception_admin');
    expect(await errorOf(getEmailOutboxSummary())).toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    expect(await errorOf(retryEmail('e-1'))).toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    setPersonaId('student_approved');
    expect(await errorOf(listEmailOutbox())).toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});
