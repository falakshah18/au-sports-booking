import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiUrl } from '@/lib/api/client';
import { getHistory, historyExportUrl } from '@/lib/api/endpoints';
import { addDays } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The History mock must answer like the real GET /admin/bookings/history (#70, PR #233): the
 * same row keys, the same filters (status incl. CANCELLED and repeated values, outcome), the same
 * user_summary and the same CSV columns with the formula guard.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('view_only');
});

const ALL_DATES = { from_date: '2000-01-01', to_date: '2100-12-31' } as const;

/** The keys of the backend's `HistoryItem` (app/schemas/history.py). */
const ROW_KEYS = [
  'admission_year',
  'booking_date',
  'booking_id',
  'cancellation_reason',
  'created_at',
  'end_time',
  'no_show_at',
  'no_show_by_name',
  'outcome',
  'program_name',
  'sport_id',
  'sport_name',
  'spot_no',
  'start_time',
  'status',
  'student_email',
  'student_name',
  'user_id',
  'venue_id',
  'venue_name',
];

/** The backend's CSV columns, in order (app/services/booking_history.py `COLUMNS`). */
const CSV_HEADER = [
  'Booking ID',
  'Date',
  'Start',
  'End',
  'Sport',
  'Court',
  'Student name',
  'Student email',
  'Programme',
  'Admission year',
  'Status',
  'What happened',
  'Spot',
  'Cancellation reason',
  'No-show marked at',
  'No-show marked by',
  'Booked at',
];

describe('GET /admin/bookings/history mock = real API', () => {
  it('sends exactly the real row keys', async () => {
    const page = await getHistory(ALL_DATES);
    expect(page.items.length).toBeGreaterThan(0);
    for (const row of page.items) expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
    expect(Object.keys(page).sort()).toEqual([
      'items',
      'page',
      'page_size',
      'total',
      'user_summary',
    ]);
    expect(page.user_summary).toBeNull(); // null unless user_id is given, as Pydantic sends it
  });

  it('outcome=played leaves out CONFIRMED bookings that have not ended', async () => {
    const now = mockNow().getTime();
    const played = await getHistory({ ...ALL_DATES, outcome: 'played', page_size: 100 });
    expect(played.items.length).toBeGreaterThan(0);
    for (const row of played.items) {
      expect(row.status).toBe('CONFIRMED');
      expect(Date.parse(row.end_time)).toBeLessThanOrEqual(now);
      expect(row.outcome).toBe('played');
    }
    const upcoming = await getHistory({ ...ALL_DATES, outcome: 'upcoming', page_size: 100 });
    for (const row of upcoming.items) expect(Date.parse(row.end_time)).toBeGreaterThan(now);
    const confirmed = db.bookings.filter((b) => b.status === 'CONFIRMED').length;
    expect(played.total + upcoming.total).toBe(confirmed);
  });

  it('status=CANCELLED is both cancelled statuses, and repeated statuses mean any of them', async () => {
    const cancelled = db.bookings.filter((b) => b.status.startsWith('CANCELLED')).length;
    expect((await getHistory({ ...ALL_DATES, status: 'CANCELLED' })).total).toBe(cancelled);
    expect(
      (await getHistory({ ...ALL_DATES, status: ['CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN'] }))
        .total,
    ).toBe(cancelled);
    expect((await getHistory({ ...ALL_DATES, outcome: 'cancelled' })).total).toBe(cancelled);
  });

  it('user_summary counts every matching booking, as the API does', async () => {
    const mine = await getHistory({ ...ALL_DATES, user_id: 'u-student-approved' });
    const rows = db.bookings.filter((b) => b.user_id === 'u-student-approved');
    const now = mockNow().getTime();
    expect(mine.user_summary).toEqual({
      bookings: rows.length,
      played: rows.filter((b) => b.status === 'CONFIRMED' && Date.parse(b.end_time) <= now).length,
      cancellations: rows.filter((b) => b.status.startsWith('CANCELLED')).length,
      no_shows: rows.filter((b) => b.status === 'NO_SHOW').length,
    });
  });

  it('the CSV has the real columns, IST minutes and the formula guard', async () => {
    const target = db.bookings.find((b) => b.status === 'CANCELLED_BY_ADMIN')!;
    target.cancellation_reason = '=HYPERLINK("http://evil.example","x")';
    const response = await fetch(historyExportUrl(ALL_DATES, 'csv'), { credentials: 'include' });
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM for Excel
    const text = new TextDecoder('utf-8').decode(bytes); // drops the BOM
    const [header, ...lines] = text.trimEnd().split('\r\n');
    expect(header).toBe(CSV_HEADER.join(','));
    const line = lines.find((l) => l.startsWith(`${target.id},`))!;
    expect(line).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    expect(line).toMatch(/^[^,]+,\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2} \d{2}:\d{2},/);
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="au-sports-history_2000-01-01_2100-12-31.csv"',
    );
  });

  it('no dates means the last 30 days (IST), like the API', async () => {
    const today = mockToday();
    const from = addDays(today, -29);
    const inRange = db.bookings.filter((b) => b.booking_date >= from && b.booking_date <= today);
    expect((await getHistory()).total).toBe(inRange.length);
  });

  it('rejects what the API rejects', async () => {
    for (const query of [
      'from_date=2026-12-12&to_date=2026-12-11',
      'status=nope',
      'outcome=PLAYED',
      'page_size=101',
      'page=0',
    ]) {
      const response = await fetch(`${apiUrl('/admin/bookings/history')}?${query}`, {
        credentials: 'include',
      });
      expect(response.status, query).toBe(422);
    }
  });
});
