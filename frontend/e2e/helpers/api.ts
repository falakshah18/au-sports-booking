import { expect, type Page } from '@playwright/test';
import { istMinutesOfDay } from '../clock';
import { serverDay, serverNow } from './test';

/**
 * The real API as the signed-in page sees it (`page.request` shares its cookies), so a spec can
 * check what the server stored, not only what the screen shows.
 */

interface Booking {
  venue_name: string;
  start_time: string;
  status: string;
  cancellation_reason: string | null;
}

interface RosterPlayer {
  user_id: string;
  full_name: string | null;
}

async function getJson<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.status(), `GET ${path}`).toBe(200);
  return (await response.json()) as T;
}

/** The signed-in student's bookings on `venueName` (upcoming and past), from GET /me/bookings. */
export async function myBookings(page: Page, venueName: string): Promise<Booking[]> {
  const body = await getJson<{ upcoming: Booking[]; past: Booking[] }>(page, '/me/bookings');
  return [...body.upcoming, ...body.past].filter((b) => b.venue_name === venueName);
}

/** The court's id, from GET /sports. */
export async function venueId(page: Page, venueName: string): Promise<number> {
  const sports = await getJson<{ venues: { id: number; name: string }[] }[]>(page, '/sports');
  const venue = sports.flatMap((sport) => sport.venues).find((v) => v.name === venueName);
  if (!venue) throw new Error(`No court called ${venueName}`);
  return venue.id;
}

/** Start of the hour-long slot happening now on the server, ISO 8601 in IST. */
export function currentSlotStart(): string {
  const hour = Math.floor(istMinutesOfDay(serverNow()) / 60);
  return `${serverDay()}T${String(hour).padStart(2, '0')}:00:00+05:30`;
}

/** The staff roster of one slot (GET /admin/bookings/roster). */
async function roster(page: Page, venueName: string, start: string): Promise<RosterPlayer[]> {
  const query = new URLSearchParams({ venue_id: String(await venueId(page, venueName)), start });
  const body = await getJson<{ players: RosterPlayer[] }>(
    page,
    `/admin/bookings/roster?${query.toString()}`,
  );
  return body.players;
}

/** Who booked a slot, from the staff roster (GET /admin/bookings/roster). */
export async function rosterPlayers(
  page: Page,
  venueName: string,
  start: string,
): Promise<{ name: string | null }[]> {
  return (await roster(page, venueName, start)).map((p) => ({ name: p.full_name }));
}

/** The user id of whoever booked a slot (staff only), for the ID photo endpoint. */
export async function bookerId(page: Page, venueName: string, start: string): Promise<string> {
  const [player] = await roster(page, venueName, start);
  if (!player) throw new Error(`Nobody booked ${venueName} at ${start}`);
  return player.user_id;
}
