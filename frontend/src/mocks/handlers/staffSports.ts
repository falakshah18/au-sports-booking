/**
 * Sports & courts (api-design.md "Sports & courts"; ADR-014, decision of 18 Dec 2026). Owner: the
 * Sports & courts page. [SA] only: `requireStaff('manage_setup')`, CSRF on writes, an Activity log
 * row after every change.
 *
 * Answers like the real API (staffSports.contract.test.ts checks it): `GET` lists every sport with
 * its open courts and upcoming bookings; `POST` adds a sport and "Court 1" to "Court N";
 * `PATCH` renames, sets the number of courts (reopens retired courts lowest number first, then
 * makes new ones; a lower number retires the highest) and closes or reopens, cancelling the future
 * bookings on retired courts (a closure: on every court). `?preview=true` counts what the same
 * body would cancel and saves nothing. Names are compared like the API compares them.
 */
import { http, HttpResponse } from 'msw';
import {
  isValidCourtCount,
  PREVIEW_LISTED,
  sportNameProblem,
  cleanSportName,
} from '@/features/sports/sportsModel';
import type { AdminSport, SportChangeBooking, SportChangeResult } from '@/lib/api/types';
import { nameKey } from '@/lib/text';
import { mockNow } from '../clock';
import { db, isStaffBooking, logAudit, type DbBooking, type DbUser } from '../db';
import { cancelByOffice, findSport, OFFICE_CANCEL_REASON } from '../rules';
import { api, apiError, checkCsrf, readJson } from '../utils';
import { requireAdmin as requireStaff } from './adminGuard';

const CREATE_KEYS = ['name', 'court_count'];
const PATCH_KEYS = ['name', 'court_count', 'is_active'];

function validation(message: string) {
  return apiError(422, 'VALIDATION_ERROR', message);
}

function strictBody(body: unknown, allowed: readonly string[]): Response | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return validation('Send a JSON object.');
  }
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  return extra === undefined ? null : validation(`Unknown field: ${extra}.`);
}

/** Court number of a name: its trailing digits, 0 when it has none (backend `court_number`). */
const courtNumber = (name: string) => Number(/(\d{1,6})\s*$/u.exec(name)?.[1] ?? 0);
const byNumber = (a: { name: string; id: number }, b: { name: string; id: number }) =>
  courtNumber(a.name) - courtNumber(b.name) ||
  nameKey(a.name).localeCompare(nameKey(b.name)) ||
  a.id - b.id;

const venuesOf = (sportId: number) => db.venues.filter((v) => v.sport_id === sportId);
const nowMs = () => mockNow().getTime();
const upcoming = (venueIds: number[]): DbBooking[] =>
  db.bookings.filter(
    (b) =>
      venueIds.includes(b.venue_id) && b.status === 'CONFIRMED' && Date.parse(b.end_time) > nowMs(),
  );

function view(sportId: number): AdminSport {
  const sport = findSport(sportId)!;
  const venues = venuesOf(sportId);
  return {
    id: sport.id,
    name: sport.name,
    is_active: sport.is_active,
    court_count: venues.filter((v) => v.is_active).length,
    upcoming_bookings_count: upcoming(venues.map((v) => v.id)).length,
  };
}

/** The word before the number the sport's courts share ("Table"), else "Court" (backend `_prefix`). */
function sharedPrefix(names: string[]): string {
  const prefixes = new Set(
    names.map((name) => /^(.*?)\s*\d{1,6}$/u.exec(name.split(/\s+/u).join(' '))?.[1]?.trim() ?? ''),
  );
  const only = prefixes.size === 1 ? [...prefixes][0] : '';
  return only || 'Court';
}

/** The courts to reopen, retire and create so `target` are open (backend `plan_court_count`). */
function plan(sportId: number, target: number) {
  const courts = venuesOf(sportId);
  const active = courts.filter((v) => v.is_active).sort(byNumber);
  const retired = courts.filter((v) => !v.is_active).sort(byNumber);
  const missing = target - active.length;
  if (missing < 0) return { reopen: [], retire: active.slice(target).reverse(), create: [] };
  const reopen = retired.slice(0, missing);
  const taken = new Set(courts.map((v) => nameKey(v.name)));
  const prefix = sharedPrefix(courts.map((v) => v.name));
  const create: string[] = [];
  for (let n = 1; create.length < missing - reopen.length; n++) {
    if (!taken.has(nameKey(`${prefix} ${n}`))) create.push(`${prefix} ${n}`);
  }
  return { reopen, retire: [], create };
}

function courtsPhrase(names: string[]): string {
  const sorted = [...new Set(names)].sort(
    (a, b) => courtNumber(a) - courtNumber(b) || a.localeCompare(b),
  );
  if (sorted.length <= 1) return sorted[0] ?? 'a court';
  if (sorted.length <= 3) return `${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)}`;
  return `${sorted[0]}, ${sorted[1]} and ${sorted.length - 2} other courts`;
}

function audit(
  user: DbUser,
  action: 'SPORT_CREATED' | 'SPORT_UPDATED',
  sportId: number,
  summary: string,
  details: Record<string, unknown>,
) {
  logAudit({
    actor_id: user.id,
    actor_name: user.full_name ?? user.email,
    actor_role: user.role,
    action_type: action,
    target_type: 'sport',
    target_id: String(sportId),
    summary,
    details,
    created_at: mockNow().toISOString(),
  });
}

function nameCheck(name: unknown): Response | null {
  if (typeof name !== 'string') return validation('Give the sport a name.');
  const problem = sportNameProblem(name);
  return problem ? validation(problem) : null;
}

function duplicateOf(name: string, excludeId?: number): Response | null {
  const key = nameKey(name);
  const clash = db.sports.find((s) => s.id !== excludeId && nameKey(s.name) === key);
  return clash
    ? apiError(
        409,
        'DUPLICATE_RESOURCE',
        `There is already a sport called "${clash.name}". Pick a different name.`,
      )
    : null;
}

export const staffSportsHandlers = [
  /** [SA] Every sport, open or closed, with its open courts and upcoming bookings. */
  http.get(api('/admin/sports'), () => {
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const sports = [...db.sports].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    return HttpResponse.json(
      sports.map((s) => view(s.id)),
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }),

  /** [SA] A sport and its whole courts, 201. */
  http.post(api('/admin/sports'), async ({ request }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const body = await readJson<Record<string, unknown>>(request);
    const bad = strictBody(body, CREATE_KEYS) ?? nameCheck(body.name);
    if (bad) return bad;
    if (!isValidCourtCount(body.court_count)) {
      return validation('Give the number of courts, from 1 to 20.');
    }
    const name = cleanSportName(body.name as string);
    const taken = duplicateOf(name);
    if (taken) return taken;
    const id = Math.max(0, ...db.sports.map((s) => s.id)) + 1;
    db.sports.push({
      id,
      name,
      is_active: true,
      daily_quota_override: null,
      slot_duration_override: null,
    });
    let nextVenue = Math.max(0, ...db.venues.map((v) => v.id));
    for (let n = 1; n <= body.court_count; n++) {
      db.venues.push({
        id: ++nextVenue,
        sport_id: id,
        name: `Court ${n}`,
        capacity: 1,
        is_active: true,
      });
    }
    audit(
      user,
      'SPORT_CREATED',
      id,
      `${user.full_name ?? user.email} added the sport ${name} with ${body.court_count} ${body.court_count === 1 ? 'court' : 'courts'}.`,
      {
        after: { name, court_count: body.court_count, is_active: true },
      },
    );
    return HttpResponse.json(view(id), { status: 201, headers: { 'Cache-Control': 'no-store' } });
  }),

  /** [SA] Rename, set the number of courts, close or reopen; `?preview=true` saves nothing. */
  http.patch(api('/admin/sports/:id'), async ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireStaff('manage_setup');
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const previews = url.searchParams.getAll('preview');
    if (previews.length > 1) return validation('Send preview only once.');
    if (previews.length === 1 && !['true', 'false'].includes(previews[0])) {
      return validation('preview must be true or false.');
    }
    const preview = previews[0] === 'true';
    const id = Number(params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2 ** 31 - 1)
      return validation('That id is not valid.');
    const body = await readJson<Record<string, unknown>>(request);
    const bad = strictBody(body, PATCH_KEYS);
    if (bad) return bad;
    if (Object.keys(body).length === 0) {
      return validation('Send at least one of name, court_count or is_active.');
    }
    for (const key of Object.keys(body)) {
      if (body[key] === null) return validation(`Leave ${key} out instead of sending null.`);
    }
    if ('name' in body) {
      const problem = nameCheck(body.name);
      if (problem) return problem;
    }
    if ('court_count' in body && !isValidCourtCount(body.court_count)) {
      return validation('Give the number of courts, from 1 to 20.');
    }
    if ('is_active' in body && typeof body.is_active !== 'boolean') {
      return validation('is_active must be true or false.');
    }
    const sport = findSport(id);
    if (!sport) return apiError(404, 'NOT_FOUND', "We couldn't find that sport.");

    const venues = venuesOf(id);
    const closing = sport.is_active && body.is_active === false;
    const steps =
      'court_count' in body
        ? plan(id, body.court_count as number)
        : { reopen: [], retire: [], create: [] };
    const affected = closing ? [...venues].sort(byNumber) : steps.retire;
    const bookings = upcoming(affected.map((v) => v.id)).sort(
      (a, b) => Date.parse(a.start_time) - Date.parse(b.start_time) || a.id.localeCompare(b.id),
    );
    const students = new Set(bookings.map((b) => b.user_id));

    if (preview) {
      const listed: SportChangeBooking[] = bookings.slice(0, PREVIEW_LISTED).map((b) => ({
        booking_id: b.id,
        student_name: db.users.find((u) => u.id === b.user_id)?.full_name ?? 'Student',
        booked_by_staff: isStaffBooking(b),
        venue_name: db.venues.find((v) => v.id === b.venue_id)?.name ?? '',
        start_time: b.start_time,
        end_time: b.end_time,
      }));
      return HttpResponse.json({
        affected_bookings_count: bookings.length,
        affected_students_count: students.size,
        courts: affected.map((v) => ({
          name: v.name,
          bookings_count: bookings.filter((b) => b.venue_id === v.id).length,
        })),
        bookings: listed,
      });
    }

    const before = {
      name: sport.name,
      court_count: venues.filter((v) => v.is_active).length,
      is_active: sport.is_active,
    };
    const wanted = { ...before, ...body };
    const changed = (Object.keys(before) as Array<keyof typeof before>).filter(
      (key) => before[key] !== wanted[key],
    );
    const nothing = (): SportChangeResult => ({
      sport: view(id),
      cancelled_bookings_count: 0,
      cancelled_students_count: 0,
    });
    if (changed.length === 0) return HttpResponse.json(nothing());
    if (changed.includes('name')) {
      const name = cleanSportName(body.name as string);
      const taken = duplicateOf(name, id);
      if (taken) return taken;
      wanted.name = name;
      if (name === before.name) changed.splice(changed.indexOf('name'), 1);
    }

    // Each student's bookings are cancelled with the courts that student lost (or the sport).
    const byStudent = new Map<string, DbBooking[]>();
    for (const booking of bookings) {
      byStudent.set(booking.user_id, [...(byStudent.get(booking.user_id) ?? []), booking]);
    }
    for (const mine of byStudent.values()) {
      const reason = closing
        ? OFFICE_CANCEL_REASON.sportClosed(sport.name)
        : OFFICE_CANCEL_REASON.courtClosed(
            courtsPhrase(mine.map((b) => db.venues.find((v) => v.id === b.venue_id)!.name)),
          );
      cancelByOffice(mine, reason);
    }
    for (const venue of steps.retire) venue.is_active = false;
    for (const venue of steps.reopen) venue.is_active = true;
    let nextVenue = Math.max(0, ...db.venues.map((v) => v.id));
    for (const name of steps.create) {
      db.venues.push({ id: ++nextVenue, sport_id: id, name, capacity: 1, is_active: true });
    }
    sport.name = wanted.name;
    sport.is_active = wanted.is_active;

    const details: Record<string, unknown> = {
      before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, wanted[k]])),
    };
    if (affected.length > 0) {
      details.affected_bookings_count = bookings.length;
      details.affected_students_count = students.size;
    }
    audit(
      user,
      'SPORT_UPDATED',
      id,
      `${user.full_name ?? user.email} changed the sport ${wanted.name}.`,
      details,
    );
    return HttpResponse.json({
      sport: view(id),
      cancelled_bookings_count: bookings.length,
      cancelled_students_count: students.size,
    } satisfies SportChangeResult);
  }),
];
