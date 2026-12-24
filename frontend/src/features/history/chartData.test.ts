import { describe, expect, it } from 'vitest';
import {
  barPercent,
  chartRange,
  courtSeries,
  hourRangeLabel,
  hourSeries,
  monthSeries,
  peakHours,
} from './chartData';

describe('history chart data (G26: three fixed charts)', () => {
  it('covers the last 12 months, this one included, and never more than 366 days', () => {
    expect(chartRange('2026-12-11')).toEqual({ from: '2026-01-01', to: '2026-12-11' });
    expect(chartRange('2026-03-31')).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(chartRange('2028-02-29')).toEqual({ from: '2027-03-01', to: '2028-02-29' });
    expect(chartRange('2027-01-01')).toEqual({ from: '2026-02-01', to: '2027-01-01' });
  });

  it('fills every month of the range, so a single month or no data still draws 12 bars', () => {
    const empty = monthSeries([], '2026-01-01', '2026-12-11');
    expect(empty).toHaveLength(12);
    expect(empty.every((m) => m.bookings === 0)).toBe(true);
    expect(empty[0]).toMatchObject({ month: '2026-01', short: 'Jan', long: 'January 2026' });
    expect(empty[11]).toMatchObject({ month: '2026-12', short: 'Dec', long: 'December 2026' });

    const one = monthSeries(
      [
        {
          month: '2026-11',
          bookings: 42,
          cancellations: 3,
          active_users: 5,
          new_users: 2,
          total_players: 0,
        },
        // Outside the range (a stale or odd server row): ignored, never an extra bar.
        {
          month: '2025-12',
          bookings: 99,
          cancellations: 0,
          active_users: 0,
          new_users: 0,
          total_players: 0,
        },
      ],
      '2026-01-01',
      '2026-12-11',
    );
    expect(one).toHaveLength(12);
    expect(one[10]).toMatchObject({ month: '2026-11', bookings: 42 });
    expect(one.reduce((sum, m) => sum + m.bookings, 0)).toBe(42);

    // Across a new year.
    expect(monthSeries([], '2025-04-01', '2026-03-31').map((m) => m.short)).toEqual([
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
      'Jan',
      'Feb',
      'Mar',
    ]);
  });

  it('fills the hours between the first and last busy hour; none at all is an empty list', () => {
    expect(hourSeries([])).toEqual([]);
    expect(
      hourSeries([
        { hour: 18, bookings: 5 },
        { hour: 16, bookings: 2 },
      ]),
    ).toEqual([
      { hour: 16, bookings: 2 },
      { hour: 17, bookings: 0 },
      { hour: 18, bookings: 5 },
    ]);
    // Bad hours from a broken response are dropped instead of drawing 1000 bars.
    expect(hourSeries([{ hour: 99, bookings: 1 }])).toEqual([]);
  });

  it('labels hours in 12-hour IST time', () => {
    expect(hourRangeLabel(0)).toBe('12–1 AM');
    expect(hourRangeLabel(11)).toBe('11 AM–12 PM');
    expect(hourRangeLabel(17)).toBe('5–6 PM');
    expect(hourRangeLabel(23)).toBe('11 PM–12 AM');
  });

  it('never divides by zero or draws past the edge', () => {
    expect(barPercent(0, 0)).toBe(0);
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(-3, 10)).toBe(0);
    expect(barPercent(Number.NaN, 10)).toBe(0);
    expect(barPercent(30, 10)).toBe(100);
  });

  it('sorts courts by use and names each once with its sport', () => {
    const rows = courtSeries([
      {
        venue_id: 1,
        venue_name: 'Court 1',
        sport_name: 'Badminton',
        capacity: 1,
        bookings: 10,
        total_players: 0,
        avg_party_size: null,
        booked_minutes: 600,
        available_minutes: 6000,
        utilization_pct: 10,
      },
      {
        venue_id: 2,
        venue_name: 'Tennis Court 2',
        sport_name: 'Tennis',
        capacity: 1,
        bookings: 50,
        total_players: 0,
        avg_party_size: null,
        booked_minutes: 3000,
        available_minutes: 6000,
        utilization_pct: 50,
      },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Tennis Court 2', 'Badminton · Court 1']);
  });

  it('says "under 1%" for a court that was used a little, never "0%" (real 12-month ranges)', () => {
    const court = (venue_id: number, bookings: number, utilization_pct: number) => ({
      venue_id,
      venue_name: `Court ${venue_id}`,
      sport_name: 'Badminton',
      capacity: 1,
      bookings,
      total_players: 0,
      avg_party_size: null,
      booked_minutes: bookings * 60,
      available_minutes: 251_280,
      utilization_pct,
    });
    // The API rounds a booked court's tiny share to 0.0: its bookings still say it was used.
    const rows = courtSeries([court(1, 0, 0), court(2, 14, 0.3), court(3, 7, 0.2), court(5, 2, 0)]);
    expect(rows.map((r) => [r.venueId, r.useLabel])).toEqual([
      [2, 'under 1%'],
      [3, 'under 1%'],
      [5, 'under 1%'],
      [1, '0%'],
    ]);
    expect(rows.find((r) => r.venueId === 5)).toMatchObject({ used: true, usePct: 0 });
    expect(rows[0].used).toBe(true);
    expect(rows.find((r) => r.venueId === 1)!.used).toBe(false);
    expect(courtSeries([court(4, 1, 12.4)])[0]).toMatchObject({ usePct: 12, useLabel: '12%' });
  });
});

/* Raters 22 Dec 2026 (android A12, tablet T08, a11y A19). The court-share fix (bookings > 0 reads
   "under 1%") is covered above, as on main (#344). */
describe('peakHours — ties are never greyed out', () => {
  it('every hour tied with the third-busiest is a peak', () => {
    const hours = [
      { hour: 12, bookings: 1 },
      { hour: 13, bookings: 1 },
      { hour: 14, bookings: 0 },
      { hour: 15, bookings: 1 },
      { hour: 17, bookings: 1 },
    ];
    expect(peakHours(hours)).toEqual([12, 13, 15, 17]);
  });

  it('the top three by count, busiest first, then by time', () => {
    const hours = [
      { hour: 9, bookings: 2 },
      { hour: 10, bookings: 9 },
      { hour: 11, bookings: 5 },
      { hour: 12, bookings: 1 },
      { hour: 18, bookings: 5 },
    ];
    expect(peakHours(hours)).toEqual([10, 11, 18]);
  });

  it('no bookings, no peaks', () => {
    expect(peakHours([{ hour: 9, bookings: 0 }])).toEqual([]);
  });
});
