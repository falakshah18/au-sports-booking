import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import { getSlotSummary, getSlots, getSports } from '@/lib/api/endpoints';
import type { IsoDate } from '@/lib/api/types';
import { courtHoursFree } from '@/features/booking/bookingUtils';
import { addDays } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/**
 * `GET /slots/summary` in the mock backend: the same contract as the API (backend
 * tests/integration/test_slot_summary_api.py). Persona "Student – approved", clock 2:20 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('expected the request to fail');
}

/** What the tiles showed before: `courtHoursFree` of every sport's own `GET /slots`. */
async function fromGrids(date?: IsoDate) {
  const sports = await getSports();
  const out = new Map<number, number>();
  for (const sport of sports)
    out.set(sport.id, courtHoursFree((await getSlots(sport.id, date)).venues));
  return out;
}

describe('GET /slots/summary (mock)', () => {
  it.each<PersonaId>(['student_approved', 'student_pending', 'admin', 'super_admin'])(
    'agrees with summing GET /slots per sport for %s',
    async (persona) => {
      setPersonaId(persona);
      const summary = await getSlotSummary();
      expect(summary.date).toBe(mockToday());
      expect(new Map(summary.sports.map((s) => [s.sport_id, s.free_slots]))).toEqual(
        await fromGrids(),
      );
      expect(summary.sports.some((s) => s.free_slots > 0)).toBe(true);
    },
  );

  it('lists the active sports by name, like GET /sports', async () => {
    db.sports[0].is_active = false;
    const summary = await getSlotSummary();
    expect(summary.sports.map((s) => s.sport_id)).toEqual((await getSports()).map((s) => s.id));
    expect(summary.sports.some((s) => s.sport_id === db.sports[0].id)).toBe(false);
  });

  it('reads another day inside the booking window', async () => {
    db.settings.advance_booking_days = 2;
    const tomorrow = addDays(mockToday(), 1);
    const summary = await getSlotSummary(tomorrow);
    expect(summary.date).toBe(tomorrow);
    expect(new Map(summary.sports.map((s) => [s.sport_id, s.free_slots]))).toEqual(
      await fromGrids(tomorrow),
    );
  });

  it('refuses days outside the window (400) and malformed dates (422)', async () => {
    db.settings.advance_booking_days = 1;
    for (const day of [addDays(mockToday(), -1), addDays(mockToday(), 2)]) {
      await expect(failure(getSlotSummary(day))).resolves.toEqual({
        status: 400,
        code: 'INVALID_WINDOW',
      });
    }
    for (const bad of ['tomorrow', '2026-02-30', '2026-12-11T10:00:00', '11-12-2026']) {
      await expect(failure(getSlotSummary(bad))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('needs a signed-in user', async () => {
    setPersonaId('signed_out');
    await expect(failure(getSlotSummary())).resolves.toEqual({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });
});
