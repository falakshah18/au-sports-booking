/**
 * History & export + the three charts (api-design.md "History & Activity Log", "Home & Numbers").
 * Owner: history page (AD09).
 *
 *   GET /admin/bookings/history?user_id=&sport_id=&venue_id=&status=&outcome=&from_date=&to_date=
 *       &q=&page=&page_size=&format=json|csv|xlsx                                  (view_history)
 *   Rows, filters, user_summary and CSV columns as the real API (#70); the xlsx is the CSV
 *   with the Excel type and name (not a real workbook: enough for the download flow).
 *   GET /admin/analytics?from_date=&to_date=   (view_dashboard; the real API's shape and rules, #73;
 *       utilisation uses today's opening hours on every day: no schedule history)
 */
import { http, HttpResponse } from 'msw';
import type {
  Analytics,
  BookingStatus,
  HistoryOutcome,
  HistoryPage,
  HistoryRow,
  HistoryUserSummary,
  Weekday,
} from '@/lib/api/types';
import { STAFF_BOOKING_LABEL } from '@/lib/staffBooking';
import {
  addDays,
  hhmmToMinutes,
  istDateTime,
  istWeekday,
  toIstDateString,
  toIstTimeString,
} from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, isStaffBooking, type DbBooking } from '../db';
import { findSport, findUser, findVenue } from '../rules';
import { api, apiError, csvFile, guardCell, paginate } from '../utils';
import { requireAdmin as requireStaff } from './adminGuard';
import { exportFilename } from './exportFilename';

const ts = (iso: string) => Date.parse(iso);
const BOOKING_STATUSES: readonly BookingStatus[] = [
  'CONFIRMED',
  'CANCELLED_BY_USER',
  'CANCELLED_BY_ADMIN',
];
const CANCELLED: readonly BookingStatus[] = ['CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN'];
const OUTCOMES: readonly HistoryOutcome[] = ['played', 'upcoming', 'cancelled'];
/** No dates at all means the last 30 days (IST), as the API. */
const DEFAULT_RANGE_DAYS = 30;

function outcomeOf(booking: DbBooking): HistoryOutcome {
  if (booking.status === 'CONFIRMED') {
    return ts(booking.end_time) <= mockNow().getTime() ? 'played' : 'upcoming';
  }
  return 'cancelled';
}

/** Exactly the keys of the API's `HistoryItem` (app/schemas/history.py). */
function toHistoryRow(booking: DbBooking): HistoryRow {
  const user = findUser(booking.user_id);
  const venue = findVenue(booking.venue_id);
  const sport = findSport(booking.sport_id);
  return {
    booking_id: booking.id,
    booking_date: booking.booking_date,
    start_time: booking.start_time,
    end_time: booking.end_time,
    sport_id: booking.sport_id,
    sport_name: sport?.name ?? 'Unknown sport',
    venue_id: booking.venue_id,
    venue_name: venue?.name ?? 'Unknown court',
    user_id: booking.user_id,
    student_name: user?.full_name ?? null,
    student_email: user?.email ?? '',
    booked_by_staff: isStaffBooking(booking),
    spot_no: booking.spot_no,
    player_count: booking.player_count ?? null,
    status: booking.status,
    outcome: outcomeOf(booking),
    cancellation_reason: booking.cancellation_reason,
    created_at: booking.created_at,
  };
}

interface HistoryQuery {
  bookings: DbBooking[];
  from: string | null;
  to: string | null;
}

/** The API's filters and checks (422 VALIDATION_ERROR for what FastAPI refuses). */
function filteredBookings(url: URL): HistoryQuery | Response {
  const p = url.searchParams;
  const invalid = (message: string) => apiError(422, 'VALIDATION_ERROR', message);
  const userId = p.get('user_id');
  const sportId = p.get('sport_id') ? Number(p.get('sport_id')) : null;
  const venueId = p.get('venue_id') ? Number(p.get('venue_id')) : null;
  const rawStatuses = p.getAll('status');
  if (
    rawStatuses.some((s) => s !== 'CANCELLED' && !BOOKING_STATUSES.includes(s as BookingStatus))
  ) {
    return invalid('Unknown status.');
  }
  const statuses = new Set<BookingStatus>(
    rawStatuses.flatMap((s) => (s === 'CANCELLED' ? CANCELLED : [s as BookingStatus])),
  );
  const outcome = p.get('outcome');
  if (outcome !== null && !OUTCOMES.includes(outcome as HistoryOutcome)) {
    return invalid('Unknown outcome.');
  }
  let from = p.get('from_date');
  let to = p.get('to_date');
  if (from && to && from > to) return invalid('from_date must be on or before to_date.');
  if (!from && !to) {
    to = mockToday();
    from = addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  }
  const q = p.get('q')?.trim().toLowerCase();
  if (q && q.length > 100) return invalid('Search must be no more than 100 characters.');
  const bookings = db.bookings
    .filter((b) => {
      if (userId && b.user_id !== userId) return false;
      if (sportId !== null && b.sport_id !== sportId) return false;
      if (venueId !== null && b.venue_id !== venueId) return false;
      if (statuses.size && !statuses.has(b.status)) return false;
      if (outcome && outcomeOf(b) !== outcome) return false;
      if (from && b.booking_date < from) return false;
      if (to && b.booking_date > to) return false;
      if (q) {
        const user = findUser(b.user_id);
        const haystack = `${user?.full_name ?? ''} ${user?.email ?? ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    // Newest start first, then newest booked first, as the API.
    .sort((a, b) => ts(b.start_time) - ts(a.start_time) || ts(b.created_at) - ts(a.created_at));
  return { bookings, from, to };
}

/** "What happened" in the spreadsheet, as the API writes it. */
function whatHappened(row: HistoryRow): string {
  switch (row.status) {
    case 'CONFIRMED':
      return row.outcome === 'played' ? 'Played' : 'Upcoming';
    case 'CANCELLED_BY_USER':
      // A staff member who cancelled their own booking (ADR-017) is not a student.
      return row.booked_by_staff ? 'Cancelled by staff member' : 'Cancelled by student';
    case 'CANCELLED_BY_ADMIN':
      return 'Cancelled by office';
  }
}

const minute = (iso: string) => `${toIstDateString(iso)} ${toIstTimeString(iso)}`;

/** The API's CSV: the same 14 columns in the same order, IST `YYYY-MM-DD HH:MM`. */
function toCsv(rows: HistoryRow[]): string {
  const header = [
    'Booking ID',
    'Date',
    'Start',
    'End',
    'Sport',
    'Court',
    'Student name',
    'Student email',
    'Booked by',
    'Status',
    'What happened',
    'Spot',
    'People',
    'Cancellation reason',
    'Booked at',
  ];
  const lines = rows.map((r) => [
    r.booking_id,
    r.booking_date,
    minute(r.start_time),
    minute(r.end_time),
    guardCell(r.sport_name),
    guardCell(r.venue_name),
    guardCell(r.student_name),
    guardCell(r.student_email),
    r.booked_by_staff ? STAFF_BOOKING_LABEL : 'Student',
    r.status,
    whatHappened(r),
    r.spot_no,
    r.player_count ?? '',
    guardCell(r.cancellation_reason),
    minute(r.created_at),
  ]);
  return csvFile(header, lines);
}

/** As the API: every matching booking, then how many were played and cancelled. */
function userSummary(bookings: DbBooking[]): HistoryUserSummary {
  return {
    bookings: bookings.length,
    played: bookings.filter((b) => outcomeOf(b) === 'played').length,
    cancellations: bookings.filter((b) => CANCELLED.includes(b.status)).length,
  };
}

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to && dates.length < 400; d = addDays(d, 1)) dates.push(d);
  return dates;
}

type Interval = [number, number];

/** Sorted, non-overlapping union (epoch ms); touching intervals join. */
function mergeIntervals(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (start >= end) continue;
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The parts of `intervals` inside `bounds` (both merged). */
function clipIntervals(intervals: Interval[], bounds: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [start, end] of intervals) {
    for (const [lo, hi] of bounds) {
      if (Math.max(start, lo) < Math.min(end, hi)) {
        out.push([Math.max(start, lo), Math.min(end, hi)]);
      }
    }
  }
  return mergeIntervals(out);
}

const intervalMinutes = (intervals: Interval[]) =>
  intervals.reduce((sum, [start, end]) => sum + (end - start) / 60_000, 0);

function buildAnalytics(from: string, to: string): Analytics {
  const now = mockNow().getTime();
  const inRange = db.bookings.filter((b) => b.booking_date >= from && b.booking_date <= to);
  // `bookings` = CONFIRMED bookings (#73).
  const counted = inRange.filter((b) => b.status === 'CONFIRMED');
  const month = (date: string) => date.slice(0, 7);
  const months = [...new Set(datesBetween(from, to).map(month))];
  const students = (rows: DbBooking[]) => new Set(rows.map((b) => b.user_id)).size;
  const newStudents = (m?: string) =>
    db.users.filter((u) => {
      if (u.role !== 'student') return false;
      const created = toIstDateString(u.created_at);
      return m ? month(created) === m : created >= from && created <= to;
    }).length;

  const totalPlayersOf = (rows: DbBooking[]) =>
    rows.reduce((sum, b) => sum + (b.player_count ?? 0), 0);
  const reportedCountOf = (rows: DbBooking[]) =>
    rows.filter((b) => typeof b.player_count === 'number').length;
  const avgPartyOf = (rows: DbBooking[]) => {
    const rep = reportedCountOf(rows);
    return rep > 0 ? Math.round((totalPlayersOf(rows) / rep) * 10) / 10 : null;
  };

  const monthly = months.map((m) => {
    const inMonth = inRange.filter((b) => month(b.booking_date) === m);
    const countedInMonth = counted.filter((b) => month(b.booking_date) === m);
    return {
      month: m,
      bookings: countedInMonth.length,
      cancellations: inMonth.filter((b) => b.status.startsWith('CANCELLED')).length,
      active_users: students(countedInMonth),
      new_users: newStudents(m),
      total_players: totalPlayersOf(countedInMonth),
    };
  });

  // Utilisation as the real API (booking-engine.md §1), with today's hours on every day (the mock
  // keeps no schedule history): per court and IST day, the open set is the opening hours plus any
  // CONFIRMED booking outside them; booked = CONFIRMED minutes; available = capacity × (open
  // minutes − blocked minutes inside the open set). Future days of the range count too.
  const { opening_time, closing_time } = db.settings;
  const days = datesBetween(from, to);
  const confirmed = inRange.filter((b) => b.status === 'CONFIRMED');
  let bookedAll = 0;
  let availableAll = 0;
  const by_court = db.venues
    .filter(
      (v) =>
        (v.is_active && findSport(v.sport_id)?.is_active) ||
        counted.some((b) => b.venue_id === v.id),
    )
    .map((venue) => ({ venue, sport: findSport(venue.sport_id)?.name ?? '' }))
    .sort(
      (a, b) =>
        a.sport.localeCompare(b.sport) ||
        a.venue.name.localeCompare(b.venue.name) ||
        a.venue.id - b.venue.id,
    )
    .map(({ venue, sport }) => {
      let bookedMins = 0;
      let available = 0;
      for (const day of days) {
        const mine = confirmed
          .filter((b) => b.venue_id === venue.id && b.booking_date === day)
          .map((b): Interval => [ts(b.start_time), ts(b.end_time)]);
        const open = mergeIntervals([
          [ts(istDateTime(day, opening_time)), ts(istDateTime(day, closing_time))],
          ...mine,
        ]);
        const blocked = clipIntervals(
          mergeIntervals(
            db.blocks
              .filter((bl) => bl.venue_id === venue.id && bl.block_date === day)
              .map((bl): Interval => [ts(bl.start_time), ts(bl.end_time)]),
          ),
          open,
        );
        bookedMins += intervalMinutes(mine);
        available += venue.capacity * (intervalMinutes(open) - intervalMinutes(blocked));
      }
      bookedAll += bookedMins;
      availableAll += available;
      const courtBookings = counted.filter((b) => b.venue_id === venue.id);
      return {
        venue_id: venue.id,
        venue_name: venue.name,
        sport_id: venue.sport_id,
        sport_name: sport,
        capacity: venue.capacity,
        bookings: courtBookings.length,
        total_players: totalPlayersOf(courtBookings),
        avg_party_size: avgPartyOf(courtBookings),
        reported_bookings: reportedCountOf(courtBookings),
        booked_minutes: Math.round(bookedMins),
        available_minutes: Math.round(available),
        utilization_pct: available > 0 ? Math.round((bookedMins / available) * 1000) / 10 : 0,
      };
    });

  const bySportMap = new Map<
    number,
    {
      sport_id: number;
      sport_name: string;
      bookings: number;
      total_players: number;
      reported_bookings: number;
      booked_minutes: number;
      available_minutes: number;
    }
  >();
  for (const c of by_court) {
    const acc = bySportMap.get(c.sport_id) ?? {
      sport_id: c.sport_id,
      sport_name: c.sport_name,
      bookings: 0,
      total_players: 0,
      reported_bookings: 0,
      booked_minutes: 0,
      available_minutes: 0,
    };
    acc.bookings += c.bookings;
    acc.total_players += c.total_players;
    acc.reported_bookings += c.reported_bookings;
    acc.booked_minutes += c.booked_minutes;
    acc.available_minutes += c.available_minutes;
    bySportMap.set(c.sport_id, acc);
  }
  const by_sport = [...bySportMap.values()].map((s) => ({
    sport_id: s.sport_id,
    sport_name: s.sport_name,
    bookings: s.bookings,
    total_players: s.total_players,
    avg_party_size:
      s.reported_bookings > 0
        ? Math.round((s.total_players / s.reported_bookings) * 10) / 10
        : null,
    booked_minutes: s.booked_minutes,
    available_minutes: s.available_minutes,
    utilization_pct:
      s.available_minutes > 0
        ? Math.round((s.booked_minutes / s.available_minutes) * 1000) / 10
        : 0,
  }));
  const cleanCourts = by_court.map(({ sport_id: _sid, reported_bookings: _rb, ...rest }) => rest);

  const hours = new Map<number, number>();
  const hourPlayers = new Map<number, number>();
  const weekdays = new Map<Weekday, number>();
  const weekdayPlayers = new Map<Weekday, number>();
  for (const b of counted) {
    const hour = Number(toIstTimeString(b.start_time).slice(0, 2));
    hours.set(hour, (hours.get(hour) ?? 0) + 1);
    hourPlayers.set(hour, (hourPlayers.get(hour) ?? 0) + (b.player_count ?? 0));
    const wd = istWeekday(b.start_time) as Weekday;
    weekdays.set(wd, (weekdays.get(wd) ?? 0) + 1);
    weekdayPlayers.set(wd, (weekdayPlayers.get(wd) ?? 0) + (b.player_count ?? 0));
  }
  // Every opening hour plus any booked hour, zeros included, in order (as the real API).
  const lastOpenHour = Math.ceil(hhmmToMinutes(closing_time) / 60);
  for (let h = Math.floor(hhmmToMinutes(opening_time) / 60); h < lastOpenHour; h += 1) {
    if (!hours.has(h)) hours.set(h, 0);
  }
  const by_hour = [...hours.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, bookings]) => ({ hour, bookings, total_players: hourPlayers.get(hour) ?? 0 }));
  const anyBookings = counted.length > 0;
  const peak_hours = anyBookings
    ? by_hour
        .filter((h) => h.bookings > 0)
        .sort((a, b) => b.bookings - a.bookings || a.hour - b.hour)
        .slice(0, 3)
        .map((h) => h.hour)
    : [];
  const low_usage_hours = anyBookings
    ? [...by_hour]
        .sort((a, b) => a.bookings - b.bookings || a.hour - b.hour)
        .slice(0, 3)
        .map((h) => h.hour)
    : [];

  return {
    from_date: from,
    to_date: to,
    pending_approvals_count: db.users.filter(
      (u) => u.role === 'student' && u.onboarding_complete && u.verification_status === 'PENDING',
    ).length,
    totals: {
      bookings: counted.length,
      played: counted.filter((b) => b.status === 'CONFIRMED' && ts(b.end_time) <= now).length,
      cancellations: inRange.filter((b) => b.status.startsWith('CANCELLED')).length,
      staff_bookings: counted.filter(isStaffBooking).length,
      total_players: totalPlayersOf(counted),
      reported_bookings: reportedCountOf(counted),
      avg_party_size: avgPartyOf(counted),
    },
    monthly,
    by_sport,
    by_court: cleanCourts,
    by_hour,
    by_weekday: ([0, 1, 2, 3, 4, 5, 6] as Weekday[]).map((weekday) => ({
      weekday,
      bookings: weekdays.get(weekday) ?? 0,
      total_players: weekdayPlayers.get(weekday) ?? 0,
    })),
    peak_hours,
    low_usage_hours,
    utilization_pct: availableAll > 0 ? Math.round((bookedAll / availableAll) * 1000) / 10 : 0,
    active_users: students(counted),
    new_users: newStudents(),
  };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const staffHistoryHandlers = [
  /** [All staff] Paginated history (json) or a spreadsheet download (csv). */
  http.get(api('/admin/bookings/history'), ({ request }) => {
    const user = requireStaff('view_history');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const format = url.searchParams.get('format') ?? 'json';
    if (!['json', 'csv', 'xlsx'].includes(format)) {
      return apiError(422, 'VALIDATION_ERROR', 'Unknown format.');
    }
    const page = Number(url.searchParams.get('page') ?? 1);
    const pageSize = Number(url.searchParams.get('page_size') ?? 25);
    if (!Number.isInteger(page) || page < 1 || page > 100_000) {
      return apiError(422, 'VALIDATION_ERROR', 'page must be 1 to 100000.');
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      return apiError(422, 'VALIDATION_ERROR', 'page_size must be 1 to 100.');
    }
    const found = filteredBookings(url);
    if (found instanceof Response) return found;
    const { bookings, from, to } = found;

    if (format !== 'json') {
      return new HttpResponse(toCsv(bookings.map(toHistoryRow)), {
        headers: {
          'Content-Type':
            format === 'csv'
              ? 'text/csv; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${exportFilename('history', from, to, format)}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const result: HistoryPage = {
      ...paginate(bookings.map(toHistoryRow), page, pageSize),
      user_summary: url.searchParams.get('user_id') ? userSummary(bookings) : null,
    };
    return HttpResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [All staff] The numbers behind the three History & export charts. */
  http.get(api('/admin/analytics'), ({ request }) => {
    const user = requireStaff('view_dashboard');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const from = url.searchParams.get('from_date') ?? '';
    const to = url.searchParams.get('to_date') ?? '';
    // #73: both dates required, from <= to, at most 366 days (the real API's sentences).
    if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
      return apiError(422, 'VALIDATION_ERROR', 'Choose a start and an end date.');
    }
    if (from > to) {
      return apiError(422, 'VALIDATION_ERROR', 'from_date must be on or before to_date.');
    }
    if (datesBetween(from, to).length > 366) {
      return apiError(422, 'VALIDATION_ERROR', 'The range can be at most 366 days.');
    }
    const format = url.searchParams.get('format') ?? 'json';
    if (!['json', 'csv', 'xlsx'].includes(format)) {
      return apiError(422, 'VALIDATION_ERROR', 'Unknown format.');
    }
    const analytics = buildAnalytics(from, to);
    if (format !== 'json') {
      const header = [
        'Section',
        'Item',
        'Bookings',
        'Total people',
        'Avg group size',
        'Utilization %',
      ];
      const rows = [
        [
          'Summary',
          `${from} to ${to}`,
          analytics.totals.bookings,
          analytics.totals.total_players,
          analytics.totals.avg_party_size ?? '',
          analytics.utilization_pct,
        ],
        ...analytics.by_sport.map((s) => [
          'Sport',
          guardCell(s.sport_name),
          s.bookings,
          s.total_players,
          s.avg_party_size ?? '',
          s.utilization_pct,
        ]),
      ];
      return new HttpResponse(csvFile(header, rows), {
        headers: {
          'Content-Type':
            format === 'csv'
              ? 'text/csv; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="ahmedabad-university-sports-usage-stats_${from}_${to}.${format}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return HttpResponse.json(analytics, {
      headers: { 'Cache-Control': 'no-store' },
    });
  }),
];
