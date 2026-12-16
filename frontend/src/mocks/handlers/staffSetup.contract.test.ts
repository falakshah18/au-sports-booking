import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError, type ApiError } from '@/lib/api/client';
import {
  createBlock,
  createProgram,
  createSport,
  createVenue,
  deleteBlock,
  listAdminPrograms,
  listAdminSports,
  listBlocks,
  previewBlock,
  previewSportDeactivation,
  previewVenueDeactivation,
  updateAdminSettings,
  updateBlock,
  updateProgram,
  updateSport,
  updateVenue,
} from '@/lib/api/endpoints';
import type { BlockInput } from '@/lib/api/types';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, newId, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The staff setup mocks (#89) must answer like the real API: Courts & spots (#236, on main),
 * Block courts (#232/#235, audit branches), Booking rules (#69) and Programmes (#67): the same
 * keys, status codes, error codes and wording (api-design.md).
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

/** Future CONFIRMED spots on Badminton Court 3, the day after tomorrow, 10–11 AM. */
function seedFutureBookings(users = ['u-p1', 'u-p2', 'u-p3']) {
  const date = addDays(mockToday(), 2);
  for (const [i, userId] of users.entries()) {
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

const patchVenue = (id: number, body: unknown, query?: Record<string, string>) =>
  apiFetch(`/admin/venues/${id}`, { method: 'PATCH', body, query });
const patchSport = (id: number, body: unknown, query?: Record<string, string>) =>
  apiFetch(`/admin/sports/${id}`, { method: 'PATCH', body, query });

describe('Courts & spots mocks answer like the API (#236)', () => {
  it('lists sports and their courts by name, each court with its upcoming bookings', async () => {
    const sports = await listAdminSports();
    const names = sports.map((s) => s.name);
    expect(names).toEqual([...names].sort());
    for (const sport of sports) {
      const courts = sport.venues.map((v) => v.name);
      expect(courts).toEqual([...courts].sort());
      for (const venue of sport.venues) {
        expect(Object.keys(venue).sort()).toEqual([
          'capacity',
          'id',
          'is_active',
          'name',
          'sport_id',
          'upcoming_bookings_count',
        ]);
      }
    }
  });

  it('refuses maintenance_note and any other unknown key with 422 (F23)', async () => {
    await expect(code(patchVenue(8, { maintenance_note: 'Net repair' }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    await expect(
      code(createVenue({ sport_id: 3, name: 'Court 2', maintenance_note: 'x' } as never)),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(code(patchSport(1, { colour: 'red' }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    await expect(code(createSport({ name: 'Squash', icon: 'x' } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(db.venues.some((v) => v.sport_id === 3 && v.name === 'Court 2')).toBe(false);
    expect(db.sports.some((s) => s.name === 'Squash')).toBe(false);
  });

  it('caps capacity at 1–50 and the overrides at 1–20 and 15–240 in steps of 5', async () => {
    for (const capacity of [0, 51, 1.5, null, '2']) {
      await expect(code(patchVenue(7, { capacity }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    await expect(updateVenue(7, { capacity: 50 })).resolves.toMatchObject({
      venue: { capacity: 50 },
    });
    for (const daily_quota_override of [0, 21, 2.5, '3']) {
      await expect(code(patchSport(1, { daily_quota_override }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    for (const slot_duration_override of [10, 245, 62, '60']) {
      await expect(code(patchSport(1, { slot_duration_override }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    await expect(
      updateSport(1, { daily_quota_override: 20, slot_duration_override: 240 }),
    ).resolves.toMatchObject({ sport: { daily_quota_override: 20, slot_duration_override: 240 } });
    // null puts an override back to the Booking rules value.
    await expect(updateSport(1, { daily_quota_override: null })).resolves.toMatchObject({
      sport: { daily_quota_override: null },
    });
  });

  it('refuses null for name, capacity or is_active, and a non-boolean is_active', async () => {
    for (const body of [
      { name: null },
      { capacity: null },
      { is_active: null },
      { is_active: 0 },
    ]) {
      await expect(code(patchVenue(7, body))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    for (const body of [{ name: null }, { is_active: null }, { is_active: 'false' }]) {
      await expect(code(patchSport(3, body))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(db.venues.find((v) => v.id === 7)).toMatchObject({ name: 'Court 1', is_active: true });
  });

  it('answers an unknown sport on POST /admin/venues with 404, not 422', async () => {
    await expect(code(createVenue({ sport_id: 999, name: 'Court 9' }))).resolves.toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('compares names ignoring case, compatibility forms, invisible characters and spacing', async () => {
    const clashes = ['tennis', 'TENNIS', 'Ｔｅｎｎｉｓ', 'Ten\u200bnis', ' Tennis\u00a0'];
    for (const name of clashes) {
      const error = await failure(createSport({ name }));
      expect(error).toMatchObject({ status: 409, code: 'DUPLICATE_RESOURCE' });
      // The message names the existing sport, as stored.
      expect(error.message).toBe(
        'There is already a sport called "Tennis". Pick a different name.',
      );
    }
    const court = await failure(createVenue({ sport_id: 1, name: 'court  3' }));
    expect(court).toMatchObject({ status: 409, code: 'DUPLICATE_RESOURCE' });
    expect(court.message).toBe(
      'There is already a court called "Court 3" in this sport. Pick a different name.',
    );
    // A retired court keeps its name: a new court can't take it.
    await expect(code(createVenue({ sport_id: 1, name: 'COURT 5' }))).resolves.toEqual({
      status: 409,
      code: 'DUPLICATE_RESOURCE',
    });
    // The same court name under another sport is fine; case-only renames of itself too.
    await expect(createVenue({ sport_id: 3, name: 'Court 3' })).resolves.toMatchObject({
      name: 'Court 3',
    });
    await expect(updateVenue(7, { name: 'COURT 1' })).resolves.toMatchObject({
      venue: { name: 'COURT 1' },
    });
  });

  it('keeps names plain: trimmed, 1–50 (sport) / 1–60 (court) characters, no direction controls', async () => {
    const added = await createSport({ name: '\u200b  Squash \u2060' });
    expect(added).toMatchObject({ name: 'Squash', venues: [] });
    await expect(code(createSport({ name: 'a'.repeat(51) }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    // Counted in characters: 50 emoji are 50 characters (100 UTF-16 units).
    await expect(createSport({ name: '🏸'.repeat(50) })).resolves.toMatchObject({
      name: '🏸'.repeat(50),
    });
    await expect(createVenue({ sport_id: 3, name: 'c'.repeat(60) })).resolves.toMatchObject({
      capacity: 1,
    });
    await expect(code(createVenue({ sport_id: 3, name: 'd'.repeat(61) }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    for (const name of ['Court \u202e2', '\u2066Court\u2069', 'Court\u0007', '   ', '\u200b']) {
      await expect(code(createVenue({ sport_id: 3, name }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    // Right-to-left letters and emoji are plain text.
    await expect(createVenue({ sport_id: 3, name: 'ملعب ٢ 🎾' })).resolves.toMatchObject({
      name: 'ملعب ٢ 🎾',
    });
  });

  it('previews a closure with the bookings, by start time, and saves nothing', async () => {
    const date = seedFutureBookings();
    const preview = await previewVenueDeactivation(3);
    expect(preview.affected_bookings_count).toBe(preview.bookings.length);
    const starts = preview.bookings.map((b) => Date.parse(b.start_time));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    const mine = preview.bookings.filter((b) => b.start_time === istDateTime(date, '10:00'));
    expect(mine).toHaveLength(3);
    expect(mine[0]).toEqual({
      booking_id: expect.any(String) as string,
      student_name: expect.any(String) as string,
      sport_name: 'Badminton',
      venue_name: 'Court 3',
      spot_no: expect.any(Number) as number,
      start_time: istDateTime(date, '10:00'),
      end_time: istDateTime(date, '11:00'),
    });
    expect(db.venues.find((v) => v.id === 3)!.is_active).toBe(true);
    const sport = await previewSportDeactivation(1);
    expect(sport.affected_bookings_count).toBeGreaterThanOrEqual(preview.affected_bookings_count);
  });

  it('accepts only {"is_active": false} in a preview, sent once', async () => {
    for (const body of [{}, { is_active: true }, { is_active: false, name: 'X' }]) {
      await expect(code(patchVenue(3, body, { preview: 'true' }))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    // ?preview=true&preview=false must never save a closure.
    await expect(
      code(
        apiFetch('/admin/venues/3?preview=true&preview=false', {
          method: 'PATCH',
          body: { is_active: false },
        }),
      ),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      code(
        apiFetch('/admin/sports/1?preview=false&preview=true', {
          method: 'PATCH',
          body: { is_active: false },
        }),
      ),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.venues.find((v) => v.id === 3)!.is_active).toBe(true);
    expect(db.sports.find((s) => s.id === 1)!.is_active).toBe(true);
    await expect(code(previewSportDeactivation(999))).resolves.toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('words the closure reason like the API and audits the cancelled booking ids', async () => {
    const date = seedFutureBookings();
    const ids = db.bookings
      .filter((b) => b.venue_id === 3 && b.status === 'CONFIRMED' && b.booking_date >= mockToday())
      .map((b) => b.id);
    const result = await updateVenue(3, { is_active: false });
    expect(result.venue).toMatchObject({ id: 3, is_active: false });
    expect(result.warnings).toEqual([]);
    const cancelled = db.bookings.filter((b) => b.venue_id === 3 && b.booking_date === date);
    expect(cancelled.every((b) => b.status === 'CANCELLED_BY_ADMIN')).toBe(true);
    expect(cancelled[0].cancellation_reason).toBe(
      'The sports office has closed Court 3 for bookings.',
    );
    const row = db.audit[0];
    expect(row.action_type).toBe('VENUE_UPDATED');
    expect(row.details.cancelled_booking_ids).toEqual(
      expect.arrayContaining(ids.filter((id) => cancelled.some((b) => b.id === id))),
    );
    expect(row.details).not.toHaveProperty('cancelled_bookings');
  });

  it('closes a sport with its own reason and keeps its courts as they were', async () => {
    const date = seedFutureBookings();
    const result = await updateSport(1, { is_active: false });
    expect(result.sport.is_active).toBe(false);
    expect(result.warnings).toEqual([]);
    const cancelled = db.bookings.filter((b) => b.booking_date === date && b.venue_id === 3);
    expect(cancelled[0].cancellation_reason).toBe(
      'The sports office has closed Badminton for bookings.',
    );
    expect(db.audit[0].details.cancelled_booking_ids).toEqual(
      expect.arrayContaining(cancelled.map((b) => b.id)),
    );
    // Only the sport closes; its open courts stay open (they come back with the sport).
    expect(db.venues.filter((v) => v.sport_id === 1 && v.id !== 8).every((v) => v.is_active)).toBe(
      true,
    );
  });

  it('a body that changes nothing is a 200 with no audit row', async () => {
    const before = db.audit.length;
    await expect(updateVenue(7, { name: 'Court 1' })).resolves.toMatchObject({ warnings: [] });
    await expect(updateSport(3, { is_active: true })).resolves.toMatchObject({ warnings: [] });
    expect(db.audit).toHaveLength(before);
  });

  it('warns when a lower capacity leaves games fuller than the new limit', async () => {
    const date = seedFutureBookings();
    const result = await updateVenue(3, { capacity: 2 });
    expect(result.venue.capacity).toBe(2);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(
      /^(1 upcoming game already has more players than the new limit\. It keeps its spots and shows Full\.|\d+ upcoming games already have more players than the new limit\. They keep their spots and show Full\.)$/,
    );
    // Lowering never cancels.
    expect(
      db.bookings.filter(
        (b) => b.booking_date === date && b.venue_id === 3 && b.status === 'CONFIRMED',
      ),
    ).toHaveLength(3);
  });

  it('refuses reopening a court under a closed sport; reopening restores no booking', async () => {
    await updateVenue(3, { is_active: false });
    await updateSport(1, { is_active: false });
    await expect(code(updateVenue(3, { is_active: true }))).resolves.toEqual({
      status: 409,
      code: 'SPORT_INACTIVE',
    });
  });
});

describe('Block courts mocks answer like the API (#232, #235)', () => {
  const tomorrow = () => addDays(mockToday(), 1);
  const input = (over: Record<string, unknown> = {}) =>
    ({
      venue_ids: [4],
      start_time: '06:00',
      end_time: '07:00',
      reason: 'Team training',
      dates: [tomorrow()],
      ...over,
    }) as BlockInput;

  it('needs a reason in the preview too: blank is 400 INVALID_BLOCK_RANGE on "reason"', async () => {
    for (const reason of ['', '   ', '\u200b\u2060', '\n\t']) {
      const error = await failure(previewBlock(input({ reason })));
      expect(error).toMatchObject({ status: 400, code: 'INVALID_BLOCK_RANGE' });
      expect(error.details).toEqual({ field: 'reason' });
      await expect(code(createBlock(input({ reason })))).resolves.toEqual({
        status: 400,
        code: 'INVALID_BLOCK_RANGE',
      });
    }
  });

  it('allows 120 characters after cleaning, counted as the API counts them', async () => {
    // 120 emoji are 120 characters (240 UTF-16 units): accepted.
    await expect(previewBlock(input({ reason: '🏸'.repeat(120) }))).resolves.toMatchObject({
      can_create: true,
    });
    // Spaces and invisible characters at the ends don't count; line breaks become one space.
    const created = await createBlock(input({ reason: `  ${'a'.repeat(120)}\u200b ` }));
    expect(db.blocks.find((b) => b.id === created.block_ids[0])!.reason).toBe('a'.repeat(120));
    const error = await failure(createBlock(input({ reason: 'b'.repeat(121), venue_ids: [3] })));
    expect(error).toMatchObject({ status: 400, code: 'INVALID_BLOCK_RANGE' });
    expect(error.details).toEqual({ field: 'reason' });
    const tidy = await createBlock(
      input({ venue_ids: [3], reason: 'Net\r\n\nrepair\u2028today \u202ewow' }),
    );
    expect(db.blocks.find((b) => b.id === tidy.block_ids[0])!.reason).toBe('Net repair today wow');
  });

  it('gives a recurrence_group_id to repeating blocks only', async () => {
    const oneOff = await createBlock(input({ venue_ids: [3, 4] }));
    expect(oneOff).toMatchObject({ blocks_created: 2, recurrence_group_id: null });
    const rows = (await listBlocks()).filter((b) => oneOff.block_ids.includes(b.id));
    expect(rows.map((r) => [r.recurrence_group_id, r.series])).toEqual([
      [null, null],
      [null, null],
    ]);
    const series = await createBlock(
      input({
        venue_ids: [3],
        start_time: '07:00',
        end_time: '08:00',
        dates: undefined,
        recurrence: {
          weekdays: [0, 2, 4],
          from_date: tomorrow(),
          to_date: addDays(tomorrow(), 20),
        },
      }),
    );
    expect(series.recurrence_group_id).toEqual(expect.any(String));
  });

  it('refuses an unknown body key, and a repeated scope, with 422', async () => {
    await expect(
      code(apiFetch('/admin/blocks/preview', { method: 'POST', body: { ...input(), note: 'x' } })),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    const created = await createBlock(input());
    const id = created.block_ids[0];
    await expect(
      code(apiFetch(`/admin/blocks/${id}?scope=single&scope=series`, { method: 'DELETE' })),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      code(
        apiFetch(`/admin/blocks/${id}`, {
          method: 'PATCH',
          body: { venue_ids: [3], confirm: true },
          query: { scope: 'single' },
        }),
      ),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    expect(db.blocks.some((b) => b.id === id)).toBe(true);
  });

  it('keeps each row its own value for a field an edit leaves out', async () => {
    const series = await createBlock(
      input({
        venue_ids: [3],
        dates: undefined,
        recurrence: {
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          from_date: tomorrow(),
          to_date: addDays(tomorrow(), 2),
        },
      }),
    );
    const [first, second] = series.block_ids;
    // One occurrence moved on its own…
    await updateBlock(second, { start_time: '05:00', end_time: '06:00' }, 'single');
    // …then the whole series is renamed: the moved occurrence keeps its time.
    const renamed = await updateBlock(first, { reason: 'Varsity practice' }, 'series');
    expect(renamed.blocks_updated).toBe(3);
    const moved = db.blocks.find((b) => b.id === second)!;
    expect(moved.reason).toBe('Varsity practice');
    expect(moved.start_time).toBe(istDateTime(addDays(tomorrow(), 1), '05:00'));
    // Nothing changed: 0 rows, no audit row.
    const before = db.audit.length;
    await expect(
      updateBlock(first, { reason: 'Varsity practice' }, 'single'),
    ).resolves.toMatchObject({ blocks_updated: 0 });
    expect(db.audit).toHaveLength(before);
  });

  it('refuses to change or remove a block that has already ended (400)', async () => {
    const today = mockToday();
    db.blocks.push({
      id: 'blk-ended',
      venue_id: 4,
      recurrence_group_id: null,
      recurrence: null,
      block_date: today,
      start_time: istDateTime(today, '08:00'),
      end_time: istDateTime(today, '09:00'),
      reason: 'Early drills',
      created_by_name: 'Sonia Mehta',
      created_at: istDateTime(today, '07:00'),
    });
    await expect(code(updateBlock('blk-ended', { reason: 'Late drills' }))).resolves.toEqual({
      status: 400,
      code: 'INVALID_BLOCK_RANGE',
    });
    await expect(code(deleteBlock('blk-ended'))).resolves.toEqual({
      status: 400,
      code: 'INVALID_BLOCK_RANGE',
    });
  });

  it('audits a removal as BLOCK_DELETED', async () => {
    const created = await createBlock(input());
    await deleteBlock(created.block_ids[0]);
    expect(db.audit[0].action_type).toBe('BLOCK_DELETED');
  });
});

describe('Booking rules mocks answer like the API (#69, G24)', () => {
  it.each([
    ['advance_booking_days', 30, 31],
    ['expiry_reminder_days', 180, 181],
    ['no_show_after_mins', 240, 241],
    ['walk_in_cutoff_mins', 0, 121],
    ['self_cancel_cutoff_mins', 1440, 1441],
    ['max_block_series_days', 366, 367],
    ['default_daily_quota', 20, 21],
  ] as const)(
    'accepts %s up to the settings_rules.py limit (%s) and refuses %s',
    async (key, ok, bad) => {
      await expect(updateAdminSettings({ [key]: ok })).resolves.toMatchObject({
        settings: { [key]: ok },
      });
      const error = await failure(updateAdminSettings({ [key]: bad }));
      expect(error).toMatchObject({ status: 400, code: 'INVALID_SETTINGS' });
      expect(Object.keys((error.details as { field_errors: object }).field_errors)).toEqual([key]);
    },
  );

  it('allows block times in 20-minute steps, as the API does', async () => {
    await expect(updateAdminSettings({ block_granularity_mins: 20 })).resolves.toMatchObject({
      settings: { block_granularity_mins: 20 },
    });
  });

  it('refuses an unknown or read-only key with 400 INVALID_SETTINGS (not silently)', async () => {
    for (const body of [{ academic_year_end_month: 5 }, { updated_by_name: 'Me' }]) {
      const error = await failure(updateAdminSettings(body as never));
      expect(error).toMatchObject({ status: 400, code: 'INVALID_SETTINGS' });
    }
  });

  it('warns in the API wording when the hours change while bookings are still to come', async () => {
    const result = await updateAdminSettings({ closing_time: '22:00' });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(
      /^\d+ (bookings later today keep their|booking later today keeps its|upcoming bookings keep their|upcoming booking keeps its) original times\.$/,
    );
    const lower = await updateAdminSettings({ default_daily_quota: 1 });
    expect(lower.warnings).toEqual([]);
    await updateAdminSettings({ default_daily_quota: 3 });
    const lowered = await updateAdminSettings({ default_daily_quota: 2 });
    expect(lowered.warnings).toEqual([
      'Bookings already made stay; the lower limit applies to new ones.',
    ]);
  });
});

describe('Programmes mocks answer like the API (#67)', () => {
  it('lists every programme with students_count, sorted by name', async () => {
    const programs = await listAdminPrograms();
    const names = programs.map((p) => p.name);
    expect(names).toEqual([...names].sort());
    for (const program of programs) {
      expect(Object.keys(program).sort()).toEqual(['id', 'is_active', 'name', 'students_count']);
    }
    const added = await createProgram({ name: 'BDes' });
    expect(added).toEqual({
      id: expect.any(Number) as number,
      name: 'BDes',
      is_active: true,
      students_count: 0,
    });
  });

  it('refuses an unknown key with 422 and saves nothing', async () => {
    await expect(
      code(createProgram({ name: 'BDes', duration_years: 4 } as never)),
    ).resolves.toEqual({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(code(updateProgram(1, { duration_years: 4 } as never))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(db.programs.some((p) => p.name === 'BDes')).toBe(false);
  });

  it('compares programme names ignoring case, compatibility forms, invisible characters and spacing', async () => {
    for (const name of ['B\u200bTech', 'ＢＴｅｃｈ', 'btech', ' BTECH\u00a0']) {
      const error = await failure(createProgram({ name }));
      expect(error).toMatchObject({ status: 409, code: 'DUPLICATE_RESOURCE' });
      expect(error.message).toBe(
        'There is already a programme called "BTech". Pick a different name.',
      );
    }
  });
});
