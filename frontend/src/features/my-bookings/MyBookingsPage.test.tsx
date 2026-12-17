import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Booking, Me, MyBookings } from '@/lib/api/types';
import { addMinutes } from '@/lib/time';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import MyBookingsPage from './MyBookingsPage';

/* Real mock backend: Ananya has Table tennis · Table 1 at 5 PM today (clock 2:20 PM). */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function renderPage(me: Me = makeMe()) {
  const user = userEvent.setup();
  renderRoutes(
    [
      { path: '/my-bookings', element: <MyBookingsPage /> },
      { path: '/book', element: <p>Book page</p> },
    ],
    { initialPath: '/my-bookings', session: makeSession(me), queryClient: createTestQueryClient() },
  );
  return { user };
}

function fakeBooking(overrides: Partial<Booking>): Booking {
  const start = addMinutes(mockNow(), 20).toISOString();
  return {
    id: 'b-x',
    user_id: 'u-student-approved',
    venue_id: 1,
    sport_id: 1,
    booking_date: '2026-12-11',
    start_time: start,
    end_time: addMinutes(start, 60).toISOString(),
    status: 'CONFIRMED',
    spot_no: 1,
    cancellation_reason: null,
    created_at: addMinutes(mockNow(), -120).toISOString(),
    booked_count: 1,
    capacity: 1,
    venue_name: 'Court 1',
    sport_name: 'Badminton',
    cancel_until: null,
    undo_until: null,
    can_cancel: false,
    ...overrides,
  };
}

describe('MyBookingsPage — Upcoming (S09)', () => {
  it('lists the booking (no player counts), the free-cancel time and the office cancellation', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    expect(screen.getByText('Upcoming (1)')).toBeInTheDocument();
    expect(within(list).getByText('Today, 5:00 – 6:00 PM')).toBeInTheDocument();
    expect(within(list).getByText('Booked')).toBeInTheDocument();
    expect(within(list).getByText('Table tennis · Table 1')).toBeInTheDocument();
    expect(within(list).getByText('Free cancellation until 4:30 PM')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Cancel booking' })).toBeInTheDocument();
    expect(list.textContent).not.toMatch(/spots?\b|Just you|You \+|\d+ of \d+|players?/i);

    // Yesterday's game cancelled by the office, with the reason quoted.
    expect(within(list).getByText('Cancelled by office')).toBeInTheDocument();
    expect(
      within(list).getByText(/“Court closed for inter-college practice. Sorry!”/),
    ).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'Book another time' })).toHaveAttribute(
      'href',
      '/book?sport=1',
    );
  });

  it('hides Cancel and explains once the cancellation cutoff has passed', async () => {
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [fakeBooking({})],
          past: [],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText(/^Free cancellation ended at/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).not.toBeInTheDocument();
  });

  it('with a cutoff of 0 says "any time before it starts"', async () => {
    // Both sides agree, as they do after staff save the rule: the server's cancel_until wins (#86).
    db.settings.self_cancel_cutoff_mins = 0;
    const me = makeMe();
    renderPage({ ...me, settings: { ...me.settings, self_cancel_cutoff_mins: 0 } });
    expect(
      await screen.findByText('Free cancellation any time before it starts at 5:00 PM'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel booking' })).toBeInTheDocument();
  });

  it('explains plainly when the sports office changed the booking first', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel booking' }));
    const sheet = await screen.findByRole('alertdialog');
    server.use(
      http.post(api('/bookings/:id/cancel'), () =>
        HttpResponse.json(
          { error_code: 'CANCELLATION_WINDOW_CLOSED', message: 'Too late.' },
          { status: 400 },
        ),
      ),
    );
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));
    expect(
      await screen.findByText("It's too late to cancel this booking yourself."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('Invite friends writes out the day of a booking made ahead, with no link', async () => {
    // Clock: Fri 11 Dec, 2:20 PM. The booking is tomorrow morning.
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [
            fakeBooking({
              booking_date: '2026-12-12',
              start_time: '2026-12-12T09:00:00+05:30',
              end_time: '2026-12-12T10:00:00+05:30',
            }),
          ],
          past: [],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    try {
      const { user } = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Invite friends' }));
      const sheet = await screen.findByRole('dialog', { name: 'Invite friends' });
      const message =
        "Let's play Badminton! I've booked Court 1 for Saturday 12 December, 9:00 – 10:00 AM. See you there.";
      expect(within(sheet).getByText(message)).toBeInTheDocument();
      await user.click(await within(sheet).findByRole('button', { name: 'Share' }));
      expect(share).toHaveBeenCalledTimes(1);
      const [data] = share.mock.calls[0] as [ShareData];
      expect(data.title).toBe('Badminton · Court 1');
      expect(data.text).toBe(message);
      expect(data.url).toBeUndefined();
    } finally {
      Reflect.deleteProperty(navigator, 'share');
      quiet.mockRestore();
    }
  });

  it('hides Cancel when self-cancellation is turned off', async () => {
    const me = makeMe();
    renderPage({ ...me, settings: { ...me.settings, enable_self_cancellation: false } });
    expect(await screen.findByText(/Cancelling yourself is turned off/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).not.toBeInTheDocument();
  });
});

describe('MyBookingsPage — cancel your booking (S10)', () => {
  it('asks first, cancels, confirms with a toast and updates the list', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel booking' }));

    const sheet = await screen.findByRole('alertdialog', { name: 'Cancel your 5:00 PM booking?' });
    expect(within(sheet).getByText('The court goes back to other students.')).toBeInTheDocument();
    expect(sheet.textContent).not.toMatch(/spot/i);
    expect(
      await within(sheet).findByText('You get the booking back — 1 left today.'),
    ).toBeInTheDocument();
    // The safe choice has focus first.
    expect(within(sheet).getByRole('button', { name: 'Keep my booking' })).toHaveFocus();

    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));
    expect(await screen.findByText('Your 5:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Upcoming (0)')).toBeInTheDocument();
  });

  it('Escape while the cancel is being sent keeps the sheet open until the answer comes', async () => {
    // Found in the browser against the real API (#86): Escape closed the sheet mid-request, the
    // cancel still went through, and the student, who meant "keep my booking", was never told.
    server.use(
      http.post(api('/bookings/:id/cancel'), async () => {
        await delay(300);
        return undefined; // fall through to the mock backend's real cancel
      }),
    );
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel booking' }));
    const sheet = await screen.findByRole('alertdialog');
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(await screen.findByText('Your 5:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('"Keep my booking" closes without cancelling', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel booking' }));
    const sheet = await screen.findByRole('alertdialog');
    await user.click(within(sheet).getByRole('button', { name: 'Keep my booking' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText('Upcoming (1)')).toBeInTheDocument();
  });
});

describe('MyBookingsPage — Past', () => {
  it('tags past bookings Played / Cancelled / Cancelled by office (no No-show)', async () => {
    const past = (id: string, status: Booking['status'], reason: string | null = null) =>
      fakeBooking({
        id,
        status,
        cancellation_reason: reason,
        start_time: '2026-12-08T18:00:00+05:30',
        end_time: '2026-12-08T19:00:00+05:30',
        booking_date: '2026-12-08',
      });
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [],
          past: [
            past('p1', 'CONFIRMED'),
            past('p3', 'CANCELLED_BY_USER'),
            past('p4', 'CANCELLED_BY_ADMIN', 'Court maintenance'),
            past('p5', 'CANCELLED_BY_ADMIN', 'VERIFICATION_EXPIRED'),
            past('p6', 'CANCELLED_BY_ADMIN', 'The sports office closed Badminton Court 5.'),
          ],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    const { user } = renderPage();
    expect(await screen.findByText('No upcoming bookings')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Past' }));

    const list = screen.getByRole('list', { name: 'Past bookings' });
    for (const tag of ['Played', 'Cancelled']) {
      expect(within(list).getByText(tag)).toBeInTheDocument();
    }
    expect(within(list).queryByText(/no-show/i)).not.toBeInTheDocument();
    expect(within(list).getAllByText('Cancelled by office')).toHaveLength(3);
    expect(within(list).getByText(/“Court maintenance”/)).toBeInTheDocument();
    // Every office cancellation shows its reason; the expiry code becomes a plain sentence.
    expect(
      within(list).getByText(
        'Your ID check runs out before this date, so this booking was cancelled.',
      ),
    ).toBeInTheDocument();
    expect(within(list).queryByText(/VERIFICATION_EXPIRED/)).not.toBeInTheDocument();
    expect(
      within(list).getByText(/“The sports office closed Badminton Court 5.”/),
    ).toBeInTheDocument();
  });
});
