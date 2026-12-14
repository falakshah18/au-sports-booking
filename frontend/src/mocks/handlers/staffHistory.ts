/**
 * History & export + the three charts (api-design.md "History & Activity Log", "Home & Numbers").
 * Owner: history page (AD09).
 *
 *   GET /admin/bookings/history?user_id=&sport_id=&venue_id=&status=&outcome=&from_date=&to_date=
 *       &q=&page=&page_size=&format=json|csv|xlsx              (view_history; real API: #70/#233)
 *   GET /admin/analytics?from_date=&to_date=   (view_dashboard; not built yet, #73's proposed shape)
 */
import { http, HttpResponse } from 'msw';
import type {
  Analytics,
  HistoryPage,
  HistoryOutcome,
  HistoryRow,
  HistoryUserSummary,
  Weekday,
} from '@/lib/api/types';
import { addDays, hhmmToMinutes, istWeekday, toIstDateString, toIstTimeString } from '@/lib/time';
import { mockNow, mockToday } from '../clock';
import { db, type DbBooking } from '../db';
import { findProgram, findSport, findUser, findVenue } from '../rules';
import { api, apiError, paginate } from '../utils';
import { requireAdmin as requireStaff } from './adminGuard';

const ts = (iso: string) => Date.parse(iso);

function outcomeOf(booking: DbBooking): HistoryOutcome {
  if (booking.status === 'NO_SHOW') return 'no_show';
  if (booking.status === 'CONFIRMED') {
    return ts(booking.end_time) <= mockNow().getTime() ? 'played' : 'upcoming';
  }
  return 'cancelled';
}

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
    program_name: findProgram(user?.program_id ?? null)?.name ?? null,
    admission_year: user?.admission_year ?? null,
    spot_no: booking.spot_no,
    status: booking.status,
    outcome: outcomeOf(booking),
    cancellation_reason: booking.cancellation_reason,
    no_show_at: booking.no_show_at,
    no_show_by_name: booking.no_show_by_name,
    created_at: booking.created_at,
  };
}

/** The real API's dates: neither given = the last 30 days (IST); one given = open on the other side. */
function historyRange(url: URL): { from: string | null; to: string | null } {
  const from = url.searchParams.get('from_date');
  const to = url.searchParams.get('to_date');
  if (!from && !to) return { from: addDays(mockToday(), -29), to: mockToday() };
  return { from, to };
}

function filteredBookings(url: URL): DbBooking[] {
  const p = url.searchParams;
  const userId = p.get('user_id');
  const sportId = p.get('sport_id') ? Number(p.get('sport_id')) : null;
  const venueId = p.get('venue_id') ? Number(p.get('venue_id')) : null;
  const statuses = p.getAll('status');
  const outcome = p.get('outcome');
  const { from, to } = historyRange(url);
  const q = p.get('q')?.trim().toLowerCase();
  return db.bookings
    .filter((b) => {
      if (userId && b.user_id !== userId) return false;
      if (sportId !== null && b.sport_id !== sportId) return false;
      if (venueId !== null && b.venue_id !== venueId) return false;
      // Repeatable: any of them; CANCELLED means both cancelled statuses (#233).
      if (
        statuses.length > 0 &&
        !statuses.some((s) =>
          s === 'CANCELLED' ? b.status.startsWith('CANCELLED') : b.status === s,
        )
      ) {
        return false;
      }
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
    .sort(
      (a, b) =>
        ts(b.start_time) - ts(a.start_time) ||
        (findUser(a.user_id)?.full_name ?? '').localeCompare(findUser(b.user_id)?.full_name ?? ''),
    );
}

/** Plain words for the spreadsheet ("Played", "No-show", …). */
function whatHappened(row: HistoryRow): string {
  switch (row.status) {
    case 'CONFIRMED':
      return row.outcome === 'played' ? 'Played' : 'Upcoming';
    case 'NO_SHOW':
      return 'No-show';
    case 'CANCELLED_BY_USER':
      return 'Cancelled by student';
    case 'CANCELLED_BY_ADMIN':
      return 'Cancelled by office';
  }
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The real export's columns, in order (api-design.md, #233). */
const CSV_COLUMNS = [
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

const istStamp = (iso: string) => `${toIstDateString(iso)} ${toIstTimeString(iso)}`;

function toCsv(rows: HistoryRow[]): string {
  const header = CSV_COLUMNS;
  const lines = rows.map((r) =>
    [
      r.booking_id,
      r.booking_date,
      istStamp(r.start_time),
      istStamp(r.end_time),
      r.sport_name,
      r.venue_name,
      r.student_name,
      r.student_email,
      r.program_name,
      r.admission_year,
      r.status,
      whatHappened(r),
      r.spot_no,
      r.cancellation_reason,
      r.no_show_at ? istStamp(r.no_show_at) : '',
      r.no_show_by_name,
      istStamp(r.created_at),
    ]
      .map(csvCell)
      .join(','),
  );
  // BOM so Excel opens UTF-8 names correctly.
  return `${String.fromCharCode(0xfeff)}${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

function userSummary(bookings: DbBooking[]): HistoryUserSummary {
  return {
    bookings: bookings.length,
    played: bookings.filter((b) => outcomeOf(b) === 'played').length,
    cancellations: bookings.filter(
      (b) => b.status === 'CANCELLED_BY_USER' || b.status === 'CANCELLED_BY_ADMIN',
    ).length,
    no_shows: bookings.filter((b) => b.status === 'NO_SHOW').length,
  };
}

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to && dates.length < 400; d = addDays(d, 1)) dates.push(d);
  return dates;
}

function buildAnalytics(from: string, to: string): Analytics {
  const now = mockNow().getTime();
  const inRange = db.bookings.filter((b) => b.booking_date >= from && b.booking_date <= to);
  // `bookings` = CONFIRMED + NO_SHOW (#73).
  const counted = inRange.filter((b) => b.status === 'CONFIRMED' || b.status === 'NO_SHOW');
  const month = (date: string) => date.slice(0, 7);
  const months = [...new Set(datesBetween(from, to).map(month))];
  const students = (rows: DbBooking[]) => new Set(rows.map((b) => b.user_id)).size;
  const newStudents = (m?: string) =>
    db.users.filter((u) => {
      if (u.role !== 'student') return false;
      const created = toIstDateString(u.created_at);
      return m ? month(created) === m : created >= from && created <= to;
    }).length;

  const monthly = months.map((m) => {
    const inMonth = inRange.filter((b) => month(b.booking_date) === m);
    const countedInMonth = counted.filter((b) => month(b.booking_date) === m);
    return {
      month: m,
      bookings: countedInMonth.length,
      cancellations: inMonth.filter((b) => b.status.startsWith('CANCELLED')).length,
      no_shows: inMonth.filter((b) => b.status === 'NO_SHOW').length,
      active_users: students(countedInMonth),
      new_users: newStudents(m),
    };
  });

  const { opening_time, closing_time } = db.settings;
  const operatingMins = hhmmToMinutes(closing_time) - hhmmToMinutes(opening_time);
  const pastDays = datesBetween(from, to < mockToday() ? to : mockToday());
  let bookedAll = 0;
  let availableAll = 0;
  const by_court = db.venues
    .filter((v) => v.is_active)
    .map((venue) => {
      const mine = counted.filter((b) => b.venue_id === venue.id);
      const bookedMins = mine
        .filter((b) => b.status === 'CONFIRMED' && ts(b.start_time) < now)
        .reduce((sum, b) => sum + (ts(b.end_time) - ts(b.start_time)) / 60_000, 0);
      const blockedMins = db.blocks
        .filter((bl) => bl.venue_id === venue.id && pastDays.includes(bl.block_date))
        .reduce((sum, bl) => sum + (ts(bl.end_time) - ts(bl.start_time)) / 60_000, 0);
      const available = Math.max(
        0,
        venue.capacity * (operatingMins * pastDays.length - blockedMins),
      );
      bookedAll += bookedMins;
      availableAll += available;
      return {
        venue_id: venue.id,
        venue_name: venue.name,
        sport_name: findSport(venue.sport_id)?.name ?? '',
        capacity: venue.capacity,
        bookings: mine.length,
        booked_minutes: Math.round(bookedMins),
        available_minutes: Math.round(available),
        utilization_pct: available > 0 ? Math.round((bookedMins / available) * 1000) / 10 : 0,
      };
    });

  const hours = new Map<number, number>();
  const weekdays = new Map<Weekday, number>();
  for (const b of counted) {
    const hour = Number(toIstTimeString(b.start_time).slice(0, 2));
    hours.set(hour, (hours.get(hour) ?? 0) + 1);
    const wd = istWeekday(b.start_time) as Weekday;
    weekdays.set(wd, (weekdays.get(wd) ?? 0) + 1);
  }
  const by_hour = [...hours.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, bookings]) => ({ hour, bookings }));
  const byCount = [...by_hour].sort((a, b) => b.bookings - a.bookings || a.hour - b.hour);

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
      no_shows: counted.filter((b) => b.status === 'NO_SHOW').length,
    },
    monthly,
    by_court,
    by_hour,
    by_weekday: ([0, 1, 2, 3, 4, 5, 6] as Weekday[]).map((weekday) => ({
      weekday,
      bookings: weekdays.get(weekday) ?? 0,
    })),
    peak_hours: byCount.slice(0, 3).map((h) => h.hour),
    low_usage_hours: [...byCount]
      .reverse()
      .slice(0, 3)
      .map((h) => h.hour),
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
      return apiError(422, 'VALIDATION_ERROR', 'Some details are not valid.');
    }
    const { from, to } = historyRange(url);
    if (from && to && from > to) {
      return apiError(422, 'VALIDATION_ERROR', 'The start date is after the end date.');
    }
    const bookings = filteredBookings(url);

    if (format !== 'json') {
      // Like the API: au-sports-history_<from>_<to>.<ext>, "start" / "end" for an open side.
      const filename = `au-sports-history_${from ?? 'start'}_${to ?? 'end'}.${format}`;
      return new HttpResponse(toCsv(bookings.map(toHistoryRow)), {
        headers: {
          // The xlsx is not a real workbook here: enough for the download flow.
          'Content-Type':
            format === 'csv'
              ? 'text/csv; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('page_size') ?? 25)));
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
    // #73: both dates required, from <= to, at most 366 days.
    if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
      return apiError(422, 'VALIDATION_ERROR', 'Choose a start and an end date.');
    }
    if (from > to) {
      return apiError(422, 'VALIDATION_ERROR', 'The start date is after the end date.');
    }
    if (datesBetween(from, to).length > 366) {
      return apiError(422, 'VALIDATION_ERROR', 'Choose at most 366 days.');
    }
    return HttpResponse.json(buildAnalytics(from, to));
  }),
];
