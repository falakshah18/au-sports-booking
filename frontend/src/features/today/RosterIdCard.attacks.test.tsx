import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import TodayPage from './TodayPage';

/*
 * Break-it tests for the booker's ID card on Today's desktop panel (22 Dec 2026). The panel stays
 * open while staff click from one booked cell to the next, so whatever the photo of one student
 * was doing (loaded, or failed) must never carry over to the next student: staff use these photos
 * to check that the person at the court is the one who booked. Mock clock 2:20 PM; Badminton
 * Court 1 is booked at 2 PM and 3 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

/** Gives Court 1's booking at `hhmm` to a new approved student called `name`. */
function court1BookedBy(hhmm: string, id: string, name: string) {
  const start = Date.parse(istDateTime(mockToday(), hhmm));
  const booking = db.bookings.find(
    (b) => b.venue_id === 1 && Date.parse(b.start_time) === start && b.status === 'CONFIRMED',
  )!;
  db.users.push({
    ...findUser(booking.user_id)!,
    id,
    full_name: name,
    email: `${id}@ahduni.edu.in`,
  });
  booking.user_id = id;
}

function renderToday() {
  setPersonaId('admin');
  const me = toMe(findUser(PERSONAS.find((p) => p.id === 'admin')!.userId!)!);
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/today', element: <TodayPage /> }], {
    initialPath: '/admin/today',
    session: makeSession(me),
    queryClient: createTestQueryClient(),
  });
  return user;
}

const panel = () => screen.getByRole('region', { name: 'Badminton · Court 1' });

describe("Today's panel: one student's ID photo never stands in for the next one's", () => {
  beforeEach(() => {
    court1BookedBy('14:00', 'u-asha', 'Asha Rao');
    court1BookedBy('15:00', 'u-bilal', 'Bilal Khan');
  });

  it("a photo that failed for one booker is still asked for when staff open the next booker's slot", async () => {
    const user = renderToday();
    await user.click(
      await screen.findByRole('button', { name: /^Badminton Court 1, 2 PM.*booked by/ }),
    );
    fireEvent.error(within(panel()).getByAltText("Front of Asha Rao's ID card"));
    expect(await within(panel()).findByRole('button', { name: 'Try again' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: /^Badminton Court 1, 3 PM.*booked by/ }));
    expect(within(panel()).getByText('Bilal Khan')).toBeInTheDocument();
    // Bilal's photo is requested, not replaced by "couldn't load" left over from Asha's.
    const front = within(panel()).getByAltText("Front of Bilal Khan's ID card");
    expect(front.getAttribute('src')).toMatch(/\/admin\/users\/u-bilal\/id-card\/front$/);
    expect(within(panel()).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(panel()).queryByRole('alert')).toBeNull();
  });

  it('a loaded photo is not reused for the next booker: theirs loads in a new picture, behind the placeholder', async () => {
    const user = renderToday();
    await user.click(
      await screen.findByRole('button', { name: /^Badminton Court 1, 2 PM.*booked by/ }),
    );
    const ashaFront = within(panel()).getByAltText("Front of Asha Rao's ID card");
    fireEvent.load(ashaFront);
    fireEvent.load(within(panel()).getByAltText("Back of Asha Rao's ID card"));

    await user.click(screen.getByRole('button', { name: /^Badminton Court 1, 3 PM.*booked by/ }));
    const bilalFront = within(panel()).getByAltText("Front of Bilal Khan's ID card");
    // Reusing Asha's <img> would keep her card on screen, under Bilal's name, until his loads.
    expect(bilalFront).not.toBe(ashaFront);
    expect(ashaFront.isConnected).toBe(false);
    // Bilal's photo is shown as loading (the pulse placeholder) until it arrives.
    expect(bilalFront.parentElement?.querySelector('.animate-pulse')).not.toBeNull();
  });
});
