import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError, type ApiError } from '@/lib/api/client';
import {
  cancelBooking,
  createBooking,
  getAnalytics,
  getHistory,
  getMyBookings,
  getSlots,
  getTodayBoard,
  historyExportUrl,
  previewAdminSport,
  previewBlock,
} from '@/lib/api/endpoints';
import type { TodayBoard } from '@/lib/api/types';
import { istDateTime } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * Open item 35 (19 Dec 2026): a staff member's own booking says "Staff" wherever staff see
 * bookings, and the mocks answer like the API (app/repositories/staff_bookings.py): the mark comes
 * from the booking's BOOKING_STAFF_SELF_CREATED Activity log row, not from the person's role now.
 * Open item 36: staff bookings stay in the counts, with an "of which staff" total. Students never
 * see the mark or who booked. Mock clock 2:20 PM IST; Badminton Court 1 is free at 4 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const at = (hhmm: string) => istDateTime(mockToday(), hhmm);
const TODAY_RANGE = { from_date: mockToday(), to_date: mockToday() } as const;

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the request to fail');
}

/** Ravi (Admin persona) books Badminton Court 1 at 4 PM for himself (ADR-017). */
async function staffBooksCourt1() {
  setPersonaId('admin');
  return createBooking({
    venue_id: 1,
    start_time: at('16:00'),
    end_time: at('17:00'),
    companions: 0,
  });
}

function playerOf(board: TodayBoard, bookingId: string) {
  for (const venue of board.venues)
    for (const slot of venue.slots)
      for (const player of slot.players) if (player.booking_id === bookingId) return player;
  return undefined;
}

describe('the "Staff" mark on staff lists (open item 35)', () => {
  it("marks the staff member's own booking on Today and History, and no student's", async () => {
    const booked = await staffBooksCourt1();

    const board = await getTodayBoard();
    expect(playerOf(board, booked.id)).toMatchObject({ user_id: 'u-ravi', booked_by_staff: true });
    const others = board.venues
      .flatMap((v) => v.slots.flatMap((s) => s.players))
      .filter((p) => p.booking_id !== booked.id);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((p) => p.booked_by_staff === false)).toBe(true);

    const history = await getHistory({ ...TODAY_RANGE, page_size: 100 });
    const row = history.items.find((r) => r.booking_id === booked.id)!;
    expect(row.booked_by_staff).toBe(true);
    expect(
      history.items.filter((r) => r.booking_id !== booked.id).every((r) => !r.booked_by_staff),
    ).toBe(true);
  });

  it("keeps the mark when the person's role changes later (it is read from the Activity log)", async () => {
    const booked = await staffBooksCourt1();
    db.users.find((u) => u.id === 'u-ravi')!.role = 'student';
    setPersonaId('super_admin');
    expect(playerOf(await getTodayBoard(), booked.id)?.booked_by_staff).toBe(true);
  });

  it('a student promoted to staff keeps their student bookings unmarked', async () => {
    const studentBooking = db.bookings.find(
      (b) =>
        b.user_id === 'u-student-approved' &&
        b.status === 'CONFIRMED' &&
        b.booking_date === mockToday(),
    )!;
    db.users.find((u) => u.id === 'u-student-approved')!.role = 'admin';
    setPersonaId('super_admin');
    expect(playerOf(await getTodayBoard(), studentBooking.id)?.booked_by_staff).toBe(false);
  });

  it('the CSV export has a "Booked by" column and a staff self-cancel is not "by student"', async () => {
    const booked = await staffBooksCourt1();
    await cancelBooking(booked.id);
    const response = await fetch(historyExportUrl(TODAY_RANGE, 'csv'), { credentials: 'include' });
    expect(response.status).toBe(200);
    const text = new TextDecoder('utf-8').decode(await response.arrayBuffer()); // drops the BOM
    const lines = text.trimEnd().split('\r\n');
    const header = lines[0].split(',');
    expect(header.indexOf('Booked by')).toBe(header.indexOf('Student email') + 1);
    const mine = lines.find((l) => l.startsWith(booked.id))!.split(',');
    expect(mine[header.indexOf('Booked by')]).toBe('Staff');
    expect(mine[header.indexOf('What happened')]).toBe('Cancelled by staff member');
    const student = lines
      .slice(1)
      .find((l) => l && !l.startsWith(booked.id))!
      .split(',');
    expect(student[header.indexOf('Booked by')]).toBe('Student');
  });

  it('the block and sport clash lists mark the staff booking', async () => {
    const booked = await staffBooksCourt1();
    const preview = await previewBlock({
      venue_ids: [1],
      start_time: '16:00',
      end_time: '17:00',
      reason: 'Coaching',
      dates: [mockToday()],
    });
    expect(preview.bookings.find((b) => b.booking_id === booked.id)?.booked_by_staff).toBe(true);

    setPersonaId('super_admin'); // Sports & courts is the Super admin's
    const closing = await previewAdminSport(1, { is_active: false });
    const listed = closing.bookings.find((b) => b.booking_id === booked.id)!;
    expect(listed.booked_by_staff).toBe(true);
    expect(closing.bookings.filter((b) => b !== listed).every((b) => !b.booked_by_staff)).toBe(
      true,
    );
  });
});

describe('analytics keep staff bookings in the counts (open item 36)', () => {
  it('counts them in bookings and names them in staff_bookings', async () => {
    setPersonaId('super_admin');
    const before = (await getAnalytics(TODAY_RANGE)).totals;
    expect(before.staff_bookings).toBe(0);
    await staffBooksCourt1();
    const after = (await getAnalytics(TODAY_RANGE)).totals;
    expect(after.bookings).toBe(before.bookings + 1);
    expect(after.staff_bookings).toBe(1);
  });
});

describe('attack: students never see the mark or who booked', () => {
  it('slots and My bookings carry no staff mark and no booker', async () => {
    await staffBooksCourt1();
    setPersonaId('student_approved');
    const slots = JSON.stringify(await getSlots(1, mockToday()));
    const mine = JSON.stringify(await getMyBookings());
    for (const text of [slots, mine]) {
      expect(text).not.toMatch(/booked_by_staff|Ravi|u-ravi|ravi\.kumar/i);
    }
  });

  it('every staff list answers 403 to a student', async () => {
    await staffBooksCourt1();
    setPersonaId('student_approved');
    const calls = [
      () => getTodayBoard(),
      () => getHistory(TODAY_RANGE),
      () => getAnalytics(TODAY_RANGE),
      () => previewAdminSport(1, { is_active: false }),
    ];
    for (const call of calls) expect((await failure(call())).status).toBe(403);
  });
});
