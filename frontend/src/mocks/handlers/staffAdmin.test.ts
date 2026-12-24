import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  addStaff,
  createBlock,
  deleteBlock,
  getAdminSettings,
  getAdminTerms,
  getAnalytics,
  getAuditLogs,
  getEmailOutboxSummary,
  getHistory,
  listEmailOutbox,
  publishAdminTerms,
  retryEmail,
  listBlocks,
  listStaff,
  previewBlock,
  previewBlockUpdate,
  removeStaff,
  updateAdminSettings,
  updateBlock,
  updateStaffRole,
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

    const created = await createBlock(input);
    expect(created).toMatchObject({ blocks_created: 1, affected_students_count: 2 });
    expect((await listBlocks()).find((b) => b.id === created.block_ids[0])?.students_notified).toBe(
      2,
    );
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

    const created = await createBlock(input);
    const createdId = created.block_ids[0];
    expect(created.affected_students_count).toBe(2);

    const editPreview = await previewBlockUpdate(createdId, { reason: 'Varsity practice' });
    expect(editPreview).toMatchObject({ can_update: true });

    await updateBlock(createdId, { reason: 'Varsity practice' });
    expect(db.blocks.find((b) => b.id === createdId)?.reason).toBe('Varsity practice');

    await expect(deleteBlock(createdId)).resolves.toEqual({ deleted_count: 1 });
    expect(db.blocks.some((b) => b.id === createdId)).toBe(false);

    setPersonaId('student_approved');
    await expect(errorOf(listBlocks())).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
    await expect(errorOf(createBlock(input))).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});

describe('booking rules', () => {
  it('answers PATCH /admin/settings with the saved settings and warnings, like the API', async () => {
    const result = await updateAdminSettings({ advance_booking_days: 1 });
    expect(Object.keys(result).sort()).toEqual(['settings', 'warnings']);
    expect(result.settings.advance_booking_days).toBe(1);
    expect(result.warnings).toEqual([]);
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

  it('has no no-show, ID-approver or terms text settings any more', async () => {
    const settings = await getAdminSettings();
    expect(settings).not.toHaveProperty('no_show_after_mins');
    expect(settings).not.toHaveProperty('id_approver_roles');
    expect(settings).not.toHaveProperty('terms_text');
  });

  it('is for Super admins only: an Admin gets 403 FORBIDDEN_ROLE (manage_setup)', async () => {
    setPersonaId('admin');
    await expect(errorOf(getAdminSettings())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    await expect(errorOf(getAdminTerms())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
  });
});

describe('rules & regulations (terms): Super admin only, versioned', () => {
  it('shows the current version, and refuses an Admin', async () => {
    const terms = await getAdminTerms();
    expect(terms.version).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(terms.rules.length).toBeGreaterThan(0);
    setPersonaId('admin');
    await expect(errorOf(getAdminTerms())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
  });

  it('publishes a new version, audits it, and refuses a stale editor', async () => {
    const current = await getAdminTerms();
    const editable = current.rules.slice(1);
    const next = [...editable, 'Return the shuttles to the box.'];
    const result = await publishAdminTerms(next, current.version);
    expect(result.created).toBe(true);
    expect(result.terms.rules).toContain('Return the shuttles to the box.');
    expect(db.audit[0].action_type).toBe('TERMS_PUBLISHED');
    // The same rules again are a no-op (200), not a new version.
    expect((await publishAdminTerms(next, result.terms.version)).created).toBe(false);
    // Someone else published since this editor opened: nothing is replaced.
    await expect(
      errorOf(publishAdminTerms([...next, 'One more.'], current.version)),
    ).resolves.toEqual({ status: 409, code: 'TERMS_VERSION_CHANGED' });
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
    // As the API (#70): every matching booking, of which played and cancelled.
    expect(mine.user_summary).toEqual({
      bookings: rows.length,
      played: rows.filter((b) => b.status === 'CONFIRMED' && Date.parse(b.end_time) <= now).length,
      cancellations: rows.filter((b) => b.status.startsWith('CANCELLED')).length,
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
      status: ['CONFIRMED', 'CANCELLED_BY_USER'],
      from_date: '2026-11-01',
      to_date: mockToday(),
      page_size: 100,
    });
    expect(both.items.length).toBeGreaterThan(0);
    expect(
      both.items.every((r) => r.status === 'CONFIRMED' || r.status === 'CANCELLED_BY_USER'),
    ).toBe(true);
  });

  it('history CSV: the real columns, in order, with a BOM and the real filename', async () => {
    const response = await fetch(`/api/v1/admin/bookings/history?format=csv&from_date=2026-12-01`, {
      credentials: 'include',
    });
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="ahmedabad-university-sports-history_from-2026-12-01.csv"',
    );
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    // UTF-8 BOM, so Excel opens non-English names correctly (text() would strip it).
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await response.text();
    expect(text.replace(/^\ufeff/, '').split('\r\n')[0]).toBe(
      'Booking ID,Date,Start,End,Sport,Court,Student name,Student email,Booked by,Status,What happened,Spot,People,Cancellation reason,Booked at',
    );
  });

  it('audit log: real item fields, the stored role first (G32), several kinds at once (G33)', async () => {
    db.audit[0] = { ...db.audit[0], actor_id: 'u-sonia', actor_role: 'admin' };
    const page = await getAuditLogs({ page_size: 100 });
    const first = page.items.find((i) => i.id === db.audit[0].id)!;
    expect(first.actor_role).toBe('admin');
    const other = page.items.find((i) => i.actor_id === 'u-ravi')!;
    expect(typeof other.actor_email).toBe('string');
    expect(other.actor_role).toBe('admin');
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

  it('audit log CSV: the real columns, a BOM, every filtered row newest first, the real filename', async () => {
    db.audit[0] = {
      ...db.audit[0],
      actor_id: 'u-sonia',
      actor_name: '=HYPERLINK("http://evil.example","x")',
    };
    const all = await getAuditLogs({ page_size: 100, from_date: '2026-01-01' });
    const response = await fetch(
      '/api/v1/admin/audit-logs?format=csv&from_date=2026-01-01&page=2&page_size=1',
      { credentials: 'include' },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="ahmedabad-university-sports-activity_from-2026-01-01.csv"',
    );
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const [header, ...lines] = (await response.text())
      .replace(/^\ufeff/, '')
      .trimEnd()
      .split('\r\n');
    expect(header).toBe('When (IST),Who,Role,What happened,Action,Target type,Target id,Details');
    // page and page_size are ignored: every matching row, as the API.
    expect(lines).toHaveLength(all.total);
    const evil = lines.find((l) => l.includes('HYPERLINK'))!;
    expect(evil).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2},"'=HYPERLINK\(""http/);
  });

  it('audit log export: the Excel type and name, and a bad format is a 422 like the API', async () => {
    const xlsx = await fetch('/api/v1/admin/audit-logs?format=xlsx', { credentials: 'include' });
    expect(xlsx.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(xlsx.headers.get('Content-Disposition')).toBe(
      'attachment; filename="ahmedabad-university-sports-activity_all-dates.xlsx"',
    );
    for (const format of ['CSV', 'pdf', '']) {
      const bad = await fetch(`/api/v1/admin/audit-logs?format=${format}`, {
        credentials: 'include',
      });
      expect(bad.status).toBe(422);
    }
  });

  it('analytics: the #73 shape, both dates, at most 366 days', async () => {
    const data = await getAnalytics({ from_date: '2026-01-01', to_date: mockToday() });
    expect(Object.keys(data).sort()).toEqual(
      [
        'active_users',
        'by_court',
        'by_hour',
        'by_sport',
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
    expect(empty.by_hour).toEqual(
      hours(8, 21).map((hour) => ({ hour, bookings: 0, total_players: 0 })),
    );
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

  it('email problems: both staff roles read them, retry needs manage_setup, never a body', async () => {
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
    setPersonaId('admin');
    // Reads need the Activity log's permission (both staff roles); the retry is Booking rules'.
    await expect(getEmailOutboxSummary()).resolves.toBeDefined();
    expect(await errorOf(retryEmail('e-1'))).toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    setPersonaId('student_approved');
    expect(await errorOf(listEmailOutbox())).toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});
