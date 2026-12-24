import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError } from '@/lib/api/client';
import { acceptTerms, createBooking, getMe, getSlots, getStaffHome } from '@/lib/api/endpoints';
import type { Me, SlotGrid } from '@/lib/api/types';
import { resetDb } from './db';
import { MOCK_TERMS } from './terms';
import { server } from './node';
import { setPersonaId, setSimulateRace, type PersonaId } from './personas';
import { ensureMockCsrfCookie } from './utils';

/** Smoke tests for the foundation's mock backend (shared by every page agent). */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function as(persona: PersonaId) {
  setPersonaId(persona);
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

describe('GET /me', () => {
  it('returns the persona, with lowercase permissions for staff and [] for students', async () => {
    as('student_approved');
    const student = (await getMe()) as Me;
    expect(student.role).toBe('student');
    expect(student.permissions).toEqual([]);

    as('admin');
    const admin = (await getMe()) as Me;
    expect(admin.role).toBe('admin');
    expect([...admin.permissions].sort()).toEqual(
      [
        'view_dashboard',
        'view_bookings',
        'manage_bookings',
        'review_ids',
        'delete_id_photos',
        'block_courts',
        'manage_staff',
        'view_history',
        'view_audit_log',
      ].sort(),
    );

    as('super_admin');
    const sa = (await getMe()) as Me;
    expect(sa.permissions).toContain('manage_setup');
    expect(sa.permissions).toHaveLength(10);
  });

  it('asks a just-approved student to accept the terms, and no other student', async () => {
    as('student_terms');
    const meher = (await getMe()) as Me;
    expect(meher.full_name).toBe('Meher Shah');
    expect(meher.verification_status).toBe('APPROVED');
    expect(meher.terms?.must_accept).toBe(true);
    expect(meher).not.toHaveProperty('must_accept_terms');

    as('student_approved');
    expect(((await getMe()) as Me).terms?.must_accept).toBe(false);
    // Staff who book have their own acceptance (ADR-017); Ravi has accepted the current rules.
    as('admin');
    expect(((await getMe()) as Me).terms?.must_accept).toBe(false);
    expect(((await getMe()) as Me).can_book).toBe(true);
  });

  it('returns null when signed out', async () => {
    as('signed_out');
    await expect(getMe()).resolves.toBeNull();
  });
});

describe('student booking', () => {
  it('derives per-user slot states', async () => {
    as('student_approved');
    const grid: SlotGrid = await getSlots(2);
    const states = grid.venues.flatMap((court) => court.slots.map((slot) => slot.state));
    expect(states).toContain('mine');
    expect(states).toContain('limit');
    expect(grid.venues[0]).toHaveProperty('name');
  });

  it('requires the CSRF header on mutations', async () => {
    as('student_approved');
    const response = await fetch(new URL('/api/v1/bookings', location.href), {
      method: 'POST',
      body: '{}',
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error_code: 'CSRF_FAILED' });
  });

  it('never shows a court as partly booked (capacity 1: no "last" state)', async () => {
    as('student_approved');
    for (const sportId of [1, 2]) {
      const grid = await getSlots(sportId);
      const states = grid.venues.flatMap((court) => court.slots.map((slot) => slot.state));
      expect(states).not.toContain('last');
    }
  });

  it('books the whole court, then refuses the same court and time again', async () => {
    as('student_approved');
    const grid = await getSlots(1);
    const court = grid.venues[0];
    const open = court.slots.find((slot) => slot.state === 'open')!;
    const booking = await createBooking({
      venue_id: court.venue_id,
      start_time: open.start,
      end_time: open.end,
      companions: 0,
    });
    expect(booking.status).toBe('CONFIRMED');
    expect(booking.capacity).toBe(1);
    expect(booking.spot_no).toBe(1);
    await expect(
      errorOf(
        createBooking({
          venue_id: court.venue_id,
          start_time: open.start,
          end_time: open.end,
          companions: 0,
        }),
      ),
    ).resolves.toEqual({ status: 409, code: 'ALREADY_BOOKED_THIS_SLOT' });
    const after = await getSlots(1);
    const slot = after.venues[0].slots.find((s) => s.start === open.start)!;
    expect(slot.state).toBe('mine');
  });

  it('answers 409 SLOT_FULL when someone books the court first (dev race toggle)', async () => {
    as('student_approved');
    setSimulateRace(true);
    const grid = await getSlots(1);
    const court = grid.venues.find((c) => c.slots.some((s) => s.state === 'open'))!;
    const open = court.slots.find((slot) => slot.state === 'open')!;
    await expect(
      errorOf(
        createBooking({
          venue_id: court.venue_id,
          start_time: open.start,
          end_time: open.end,
          companions: 0,
        }),
      ),
    ).resolves.toEqual({ status: 409, code: 'SLOT_FULL' });
    const after = await getSlots(1);
    const slot = after.venues
      .find((c) => c.venue_id === court.venue_id)!
      .slots.find((s) => s.start === open.start)!;
    expect(slot.state).toBe('full');
  });

  it('refuses to book (403 TERMS_NOT_ACCEPTED) until the terms are accepted', async () => {
    as('student_terms');
    const grid = await getSlots(1);
    const court = grid.venues.find((c) => c.slots.some((s) => s.state === 'open'))!;
    const open = court.slots.find((slot) => slot.state === 'open')!;
    const input = {
      venue_id: court.venue_id,
      start_time: open.start,
      end_time: open.end,
      companions: 0,
    };
    await expect(errorOf(createBooking(input))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    const me = await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    expect(me.terms?.must_accept).toBe(false);
    expect((await createBooking(input)).status).toBe('CONFIRMED');
  });
});

describe('staff', () => {
  it('gives both staff roles every Home card (both review IDs and block courts)', async () => {
    for (const persona of ['super_admin', 'admin'] as const) {
      as(persona);
      const home = await getStaffHome();
      expect(home.ids_waiting?.count).toBe(7);
      expect(home.upcoming_blocks).not.toBeNull();
      expect(home.today).toBeDefined();
    }
  });

  it('refuses staff without the permission (FORBIDDEN_ROLE) and students (FORBIDDEN)', async () => {
    as('admin');
    await expect(errorOf(apiFetch('/admin/settings'))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    as('student_approved');
    await expect(errorOf(getStaffHome())).resolves.toEqual({ status: 403, code: 'FORBIDDEN' });
  });

  it('answers 501 for endpoints no page agent has written yet', async () => {
    as('super_admin');
    await expect(errorOf(apiFetch('/admin/not-a-real-endpoint'))).resolves.toEqual({
      status: 501,
      code: 'NOT_IMPLEMENTED',
    });
  });
});
