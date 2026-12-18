import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError, type ApiError } from '@/lib/api/client';
import {
  createBlock,
  deleteBlock,
  listBlocks,
  previewBlock,
  updateAdminSettings,
  updateBlock,
} from '@/lib/api/endpoints';
import type { BlockInput } from '@/lib/api/types';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The staff setup mocks (#89) must answer like the real API: Block courts (#232/#235) and Booking
 * rules (#69): the same keys, status codes, error codes and wording (api-design.md). The Courts &
 * spots and Programmes pages are gone (14 Dec 2026), so their mocks and tests are too.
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
