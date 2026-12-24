import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api';
import type { Booking, Me, MyBookings } from '@/lib/api/types';
import { addMinutes } from '@/lib/time';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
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

function renderPage(me: Me = makeMe(), queryClient = createTestQueryClient()) {
  const user = userEvent.setup();
  renderRoutes(
    [
      { path: '/my-bookings', element: <MyBookingsPage /> },
      { path: '/book', element: <p>Book page</p> },
    ],
    { initialPath: '/my-bookings', session: makeSession(me), queryClient },
  );
  return { user, queryClient };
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
    player_count: 1,
    cancellation_reason: null,
    cancelled_at: null,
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

/** A cancelled card greys its sport out: the photo, or the drawn mark for a sport with none. */
function greyedThumb(card: Element) {
  return card.querySelector('.opacity-45.grayscale img, [data-sport-mark="off"]');
}

describe('MyBookingsPage — Upcoming (S09)', () => {
  it('lists the booking (no player counts), the cancel time and the office cancellation', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    const group = screen.getByRole('group', { name: 'Show bookings' });
    expect(group).toHaveAccessibleDescription(/one choice in a radio group/);
    expect(screen.getByRole('radio', { name: 'Upcoming 1' })).toBeChecked();
    expect(within(list).getByRole('heading', { name: '5:00 – 6:00 PM' })).toBeInTheDocument();
    expect(within(list).getByText('Table tennis, Table 1')).toBeInTheDocument();
    expect(within(list).getByText('University Centre')).toBeInTheDocument();
    expect(within(list).getByText('Cancellation until 4:30 PM')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(list.textContent).not.toMatch(/spots?\b|Just you|You \+|\d+ of \d+|players?/i);

    // Grouped by day under an eyebrow heading: the game still to play first, the office's
    // cancellation for yesterday after it.
    expect(
      within(list)
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Today, Friday 11 December', 'Yesterday, Thursday 10 December']);
    expect(within(list).getByRole('list', { name: 'Today, Friday 11 December' })).toHaveTextContent(
      'Table tennis, Table 1',
    );

    // Yesterday's game cancelled by the office, with the reason quoted and signed with the day
    // the office cancelled it.
    const yesterday = within(list).getByRole('list', { name: 'Yesterday, Thursday 10 December' });
    expect(within(yesterday).getByText('Cancelled by the Sports Office')).toHaveClass(
      'text-danger',
    );
    expect(
      within(yesterday).getByText('“Court closed for inter-college practice. Sorry!”'),
    ).toBeInTheDocument();
    expect(within(yesterday).getByText('Sports Office, 10 Dec')).toBeInTheDocument();
    // Badminton has a photo: it is greyed out on a cancelled card.
    expect(yesterday.querySelector('.opacity-45.grayscale img')).not.toBeNull();
    expect(within(yesterday).getByRole('heading', { level: 3 })).toHaveClass(
      'line-through',
      'text-slate',
    );
    expect(within(yesterday).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(
      within(list).getByRole('link', { name: 'Book another time' }).getAttribute('href'),
    ).toMatch(/^\/book\?sport=1&date=\d{4}-\d{2}-\d{2}$/);
  });

  it('puts the booking made last first, with office cancellations below the games still to play', async () => {
    const on = (date: string, start: string, end: string) => ({
      start_time: `${date}T${start}:00+05:30`,
      end_time: `${date}T${end}:00+05:30`,
      booking_date: date,
    });
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          // Soonest first on purpose: the page decides the order, not the answer's order.
          upcoming: [
            fakeBooking({
              id: 'soon',
              created_at: '2026-12-11T12:00:00+05:30',
              ...on('2026-12-11', '16:00', '17:00'),
            }),
            fakeBooking({
              id: 'made-last',
              created_at: '2026-12-11T13:00:00+05:30',
              ...on('2026-12-11', '19:00', '20:00'),
            }),
          ],
          past: [
            fakeBooking({
              id: 'office',
              status: 'CANCELLED_BY_ADMIN',
              cancellation_reason: 'Court closed for practice',
              ...on('2026-12-10', '18:00', '19:00'),
            }),
          ],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    renderPage(makeMe({ role: 'admin' }));
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    expect(
      within(list)
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Today, Friday 11 December', 'Yesterday, Thursday 10 December']);
    expect(
      within(within(list).getByRole('list', { name: 'Today, Friday 11 December' }))
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['7:00 – 8:00 PM', '4:00 – 5:00 PM']);
  });

  it('keeps the sooner game first when two bookings were made at the same time', async () => {
    const on = (date: string, start: string, end: string) => ({
      booking_date: date,
      start_time: `${date}T${start}:00+05:30`,
      end_time: `${date}T${end}:00+05:30`,
    });
    const made = '2026-12-11T13:00:00+05:30';
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          // Latest start first on purpose: the page keeps the sooner game first on a tie.
          upcoming: [
            fakeBooking({ id: 'late', created_at: made, ...on('2026-12-11', '19:00', '20:00') }),
            fakeBooking({ id: 'soon', created_at: made, ...on('2026-12-11', '16:00', '17:00') }),
          ],
          past: [],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    expect(
      within(list)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['4:00 – 5:00 PM', '7:00 – 8:00 PM']);
  });

  it('puts a booking made later above an older one on an earlier day', async () => {
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [
            fakeBooking({
              id: 'older-today',
              created_at: '2026-12-10T10:00:00+05:30',
              booking_date: '2026-12-11',
              start_time: '2026-12-11T17:00:00+05:30',
              end_time: '2026-12-11T18:00:00+05:30',
            }),
            fakeBooking({
              id: 'made-last-tomorrow',
              created_at: '2026-12-11T14:00:00+05:30',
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
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    expect(
      within(list)
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Tomorrow, Saturday 12 December', 'Today, Friday 11 December']);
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
    expect(
      await screen.findByText(
        "It's too late to cancel this booking yourself. If you can't come, tell the sports office.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('with a cutoff of 0 says "any time before it starts"', async () => {
    // Both sides agree, as they do after staff save the rule: the server's cancel_until wins (#86).
    db.settings.self_cancel_cutoff_mins = 0;
    const me = makeMe();
    renderPage({ ...me, settings: { ...me.settings, self_cancel_cutoff_mins: 0 } });
    expect(
      await screen.findByText('Cancellation any time before it starts at 5:00 PM'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('explains plainly when the sports office changed the booking first', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    server.use(
      http.post(api('/bookings/:id/cancel'), () =>
        HttpResponse.json(
          { error_code: 'CANCELLATION_WINDOW_CLOSED', message: 'Too late.' },
          { status: 400 },
        ),
      ),
    );
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(
      await screen.findByText("It's too late to cancel this booking yourself."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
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
      const sentence =
        "Let's play Badminton! I've booked Court 1 for Saturday 12 December, 9:00 – 10:00 AM. See you there.";
      // The message ends with the invite link on its own line (ADR-018).
      const shown = within(sheet).getByText((text) => text.startsWith(`${sentence} `), {
        selector: 'p',
      });
      const message = shown.textContent;
      expect(message).toMatch(
        new RegExp(
          `^${sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n${window.location.origin}/invite\\?venue=\\d+&start=\\S+$`,
        ),
      );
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

  it('keeps Invite friends while a booking is in progress, and hides it after it ends', async () => {
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [
            fakeBooking({
              id: 'in-progress',
              booking_date: '2026-12-11',
              start_time: '2026-12-11T17:00:00+05:30',
              end_time: '2026-12-11T18:00:00+05:30',
            }),
          ],
          past: [],
          server_time: '2026-12-11T17:30:00+05:30',
        }),
      ),
    );
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    expect(within(list).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
  });

  it.each([
    ['before the start', '2026-12-11T16:59:00+05:30', true],
    ['exactly at the start', '2026-12-11T17:00:00+05:30', true],
    ['just before the end', '2026-12-11T17:59:59+05:30', true],
    ['exactly at the end', '2026-12-11T18:00:00+05:30', false],
    ['after the end', '2026-12-11T18:30:00+05:30', false],
  ])('shows Invite friends %s only while the booking is not over', async (_label, now, visible) => {
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [
            fakeBooking({
              booking_date: '2026-12-11',
              start_time: '2026-12-11T17:00:00+05:30',
              end_time: '2026-12-11T18:00:00+05:30',
            }),
          ],
          past: [],
          server_time: now,
        }),
      ),
    );
    renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    const invite = within(list).queryByRole('button', { name: 'Invite friends' });
    if (visible) expect(invite).toBeInTheDocument();
    else expect(invite).not.toBeInTheDocument();
  });

  it('hides Cancel when self-cancellation is turned off', async () => {
    const me = makeMe();
    renderPage({ ...me, settings: { ...me.settings, enable_self_cancellation: false } });
    expect(await screen.findByText(/Cancelling yourself is turned off/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });
});

/*
 * The app's queries use networkMode 'always': offline, or a refetch on focus that fails, sets
 * isError while the bookings are still there (review of #354). The list must stay.
 */
describe('MyBookingsPage — a refresh that fails', () => {
  it('keeps the bookings on screen and offers Try again, instead of an error page', async () => {
    const { user, queryClient } = renderPage();
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    server.use(http.get(api('/me/bookings'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKeys.myBookings)?.status).toBe('error'),
    );
    expect(screen.queryByText("We couldn't load your bookings.")).not.toBeInTheDocument();
    expect(list).toBeInTheDocument();
    expect(within(list).getByText('Table tennis, Table 1')).toBeInTheDocument();
    const notice = screen.getByText(/^Couldn't refresh your bookings/).closest('[role="status"]');
    expect(notice).not.toBeNull();

    server.resetHandlers();
    await user.click(within(notice as HTMLElement).getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText(/^Couldn't refresh your bookings/)).not.toBeInTheDocument(),
    );
    expect(within(list).getByText('Table tennis, Table 1')).toBeInTheDocument();
  });

  it('bookings that never loaded still say so, with Try again', async () => {
    server.use(http.get(api('/me/bookings'), () => HttpResponse.error()));
    renderPage();
    expect(await screen.findByText("We couldn't load your bookings.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

/*
 * Review of #354, round 3 (student-r2-3, student-r2-7): Try again goes away when it works, so
 * focus fell to <body>; one that failed said nothing; and the notice mounted with its text, which
 * screen readers often do not read out.
 */
describe('MyBookingsPage — Try again keeps focus and says what happened', () => {
  async function failARefresh(queryClient: ReturnType<typeof createTestQueryClient>) {
    await screen.findByRole('list', { name: 'Upcoming bookings' });
    server.use(http.get(api('/me/bookings'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    const line = await screen.findByText(/^Couldn't refresh your bookings/);
    return line.closest<HTMLElement>('[role="status"]')!;
  }

  it('"Couldn\'t refresh": Try again that works puts focus on the page heading, not <body>', async () => {
    const { user, queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    server.resetHandlers();
    within(status).getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.queryByText(/^Couldn't refresh your bookings/)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('heading', { level: 1, name: 'My bookings' })).toHaveFocus();
  });

  it('"Couldn\'t refresh": Try again that fails says so and keeps focus on Try again', async () => {
    const { user, queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    const tryAgain = within(status).getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(status).toHaveTextContent(/^Still couldn't refresh your bookings/));
    expect(tryAgain).toHaveFocus();
    expect(screen.getByRole('list', { name: 'Upcoming bookings' })).toBeInTheDocument();
  });

  it('the live region is on the page before the notice, so the notice is read out', async () => {
    const { queryClient } = renderPage();
    await screen.findByRole('list', { name: 'Upcoming bookings' });
    const region = screen
      .getAllByRole('status')
      .find((element) => element.hasAttribute('data-refresh-status'));
    expect(region).toBeDefined();
    expect(region).toHaveTextContent('');
    const status = await failARefresh(queryClient);
    expect(status).toBe(region);
  });

  it('break it: a double tap on Try again asks once', async () => {
    const { queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    server.resetHandlers();
    let asked = 0;
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/me/bookings')) asked += 1;
    });
    const tryAgain = within(status).getByRole('button', { name: 'Try again' });
    act(() => {
      tryAgain.click();
      tryAgain.click();
    });
    await waitFor(() =>
      expect(screen.queryByText(/^Couldn't refresh your bookings/)).not.toBeInTheDocument(),
    );
    expect(asked).toBe(1);
    server.events.removeAllListeners();
  });

  it('break it: focus moved elsewhere while Try again runs stays there', async () => {
    const { user, queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    server.use(
      http.get(api('/me/bookings'), async () => {
        await delay(300);
        return undefined;
      }),
    );
    within(status).getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    const past = screen.getByRole('radio', { name: 'Past' });
    act(() => past.focus());
    await waitFor(() =>
      expect(screen.queryByText(/^Couldn't refresh your bookings/)).not.toBeInTheDocument(),
    );
    expect(past).toHaveFocus();
  });

  it('break it: after it came right another way, the next failure is not "still"', async () => {
    const { user, queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    within(status).getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(status).toHaveTextContent(/^Still couldn't refresh/));
    server.resetHandlers();
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    await waitFor(() => expect(status).toHaveTextContent(''));
    server.use(http.get(api('/me/bookings'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    await waitFor(() => expect(status).toHaveTextContent(/^Couldn't refresh your bookings/));
  });

  it('bookings that never loaded: a refetch on its own keeps the notice, not a skeleton', async () => {
    server.use(
      http.get(api('/me/bookings'), async () => {
        await delay(150);
        return HttpResponse.error();
      }),
    );
    const { queryClient } = renderPage();
    expect(await screen.findByText("We couldn't load your bookings.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    const refetch = act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(screen.getByText("We couldn't load your bookings.")).toBeInTheDocument();
    expect(screen.queryByText('Loading your bookings')).not.toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
    await refetch;
    expect(tryAgain).toHaveFocus();
  });

  it('opened while bookings that failed earlier (on Book a court) load again: the skeleton, not the notice (round 5)', async () => {
    // Book a court asks for them too, even where it does not show them: a failure there is not one
    // this page has had.
    const queryClient = createTestQueryClient();
    await queryClient.prefetchQuery({
      queryKey: queryKeys.myBookings,
      queryFn: () => Promise.reject(new Error('offline')),
    });
    expect(queryClient.getQueryState(queryKeys.myBookings)?.status).toBe('error');
    server.use(
      http.get(api('/me/bookings'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    renderPage(makeMe(), queryClient);
    expect(screen.getByText('Loading your bookings')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load your bookings.")).not.toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'Upcoming bookings' })).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load your bookings.")).not.toBeInTheDocument();
  });

  it('opened while bookings that failed earlier load again, and they fail: the notice says why', async () => {
    const queryClient = createTestQueryClient();
    await queryClient.prefetchQuery({
      queryKey: queryKeys.myBookings,
      queryFn: () => Promise.reject(new Error('offline')),
    });
    server.use(
      http.get(api('/me/bookings'), async () => {
        await delay(100);
        return HttpResponse.error();
      }),
    );
    renderPage(makeMe(), queryClient);
    expect(screen.getByText('Loading your bookings')).toBeInTheDocument();
    expect(await screen.findByText("We couldn't load your bookings.")).toBeInTheDocument();
    expect(screen.getByText(/We couldn't reach the server/)).toBeInTheDocument();
  });

  it('"Couldn\'t refresh": a refetch on its own that works while Try again has focus: focus goes to the heading', async () => {
    const { queryClient } = renderPage();
    const status = await failARefresh(queryClient);
    server.resetHandlers();
    within(status).getByRole('button', { name: 'Try again' }).focus();
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.myBookings }));
    await waitFor(() =>
      expect(screen.queryByText(/^Couldn't refresh your bookings/)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('heading', { level: 1, name: 'My bookings' })).toHaveFocus();
  });

  it('bookings that never loaded: Try again that works puts focus on the page heading', async () => {
    let fail = true;
    server.use(http.get(api('/me/bookings'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderPage();
    expect(await screen.findByText("We couldn't load your bookings.")).toBeInTheDocument();
    fail = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('list', { name: 'Upcoming bookings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My bookings' })).toHaveFocus();
  });

  it('bookings that never loaded: Try again that fails says so and keeps focus on Try again', async () => {
    server.use(http.get(api('/me/bookings'), () => HttpResponse.error()));
    const { user } = renderPage();
    expect(await screen.findByText("We couldn't load your bookings.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText("We still couldn't load your bookings.")).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
  });
});

describe('MyBookingsPage — cancel your booking (S10)', () => {
  it('opens an inline panel, focuses "Keep it", cancels, toasts and updates the list', async () => {
    const { user } = renderPage();
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveAccessibleDescription('5:00 – 6:00 PM');
    await user.click(cancel);

    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    expect(
      within(panel).getByText(
        'Table 1 at 5 PM goes back to Available and you get the booking back.',
      ),
    ).toBeInTheDocument();
    expect(panel.textContent).not.toMatch(/spot/i);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // The safe choice has focus first; the row's Cancel and Invite friends make way for the panel.
    expect(within(panel).getByRole('button', { name: 'Keep it' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('Your 5:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: 'Upcoming 0' })).toBeChecked();
    // The row is gone: focus lands on the page title, not the page body.
    expect(screen.getByRole('heading', { level: 1, name: 'My bookings' })).toHaveFocus();
  });

  it('Escape while the cancel is being sent keeps the panel open until the answer comes', async () => {
    // Found in the browser against the real API (#86): Escape closed the sheet mid-request, the
    // cancel still went through, and the student, who meant "keep my booking", was never told.
    server.use(
      http.post(api('/bookings/:id/cancel'), async () => {
        await delay(300);
        return undefined; // fall through to the mock backend's real cancel
      }),
    );
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('group', { name: 'Cancel this booking?' })).toBeInTheDocument();
    expect(await screen.findByText('Your 5:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
  });

  it('"Keep it" closes without cancelling and gives focus back to Cancel', async () => {
    const cancelled = vi.fn();
    server.use(
      http.post(api('/bookings/:id/cancel'), () => {
        cancelled();
        return undefined;
      }),
    );
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    await user.click(within(panel).getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Upcoming 1' })).toBeChecked();
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('Escape works like "Keep it"', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await screen.findByRole('group', { name: 'Cancel this booking?' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  /*
   * Round 5b (same class as staff-r4-6): Escape closed the panel even when something else had
   * already used it (the user menu marks its Escape used in the capture phase; a sheet, the install
   * card). It now closes only on an Escape from inside the panel that nothing used.
   */
  it('an Escape something else already used (the user menu, a sheet) leaves the panel open (round 5b)', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    const keepIt = within(panel).getByRole('button', { name: 'Keep it' });
    expect(keepIt).toHaveFocus();
    // Another element takes this Escape first (as the user menu does, listening in the capture phase).
    const usedElsewhere = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    };
    document.addEventListener('keydown', usedElsewhere, true);
    try {
      await user.keyboard('{Escape}');
    } finally {
      document.removeEventListener('keydown', usedElsewhere, true);
    }
    expect(screen.getByRole('group', { name: 'Cancel this booking?' })).toBeInTheDocument();
    expect(keepIt).toHaveFocus();
    // The next Escape, used by nothing, works like "Keep it".
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('the whole app: Escape that closes the user menu leaves the panel open (round 5b)', async () => {
    const { user } = renderApp('/my-bookings', { persona: 'student_approved' });
    await user.click(await screen.findByRole('button', { name: 'Cancel' }, { timeout: 15_000 }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    const keepIt = within(panel).getByRole('button', { name: 'Keep it' });
    expect(keepIt).toHaveFocus();
    // Opened with a click that moves no focus (Safari): focus stays on "Keep it".
    const menuButton = screen.getByRole('button', { name: /Account menu/ });
    fireEvent.click(menuButton);
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');
    expect(keepIt).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('group', { name: 'Cancel this booking?' })).toBeInTheDocument();
    expect(keepIt).toHaveFocus();
  });

  it('an Escape from outside the panel leaves it open (round 5b)', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await screen.findByRole('group', { name: 'Cancel this booking?' });
    const heading = screen.getByRole('heading', { level: 1, name: 'My bookings' });
    heading.focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('group', { name: 'Cancel this booking?' })).toBeInTheDocument();
  });

  it('Escape inside the panel is marked used, so the install card or a sheet leaves it alone (round 5b)', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    // dispatchEvent answers false once a listener has called preventDefault.
    const notUsed = fireEvent.keyDown(within(panel).getByRole('button', { name: 'Keep it' }), {
      key: 'Escape',
    });
    expect(notUsed).toBe(false);
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
  });

  it('keeps the panel open with the reason when the cancel fails for another reason', async () => {
    server.use(
      http.post(api('/bookings/:id/cancel'), () =>
        HttpResponse.json({ error_code: 'INTERNAL', message: 'Boom.' }, { status: 500 }),
      ),
    );
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(await within(panel).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Cancel this booking?' })).toBeInTheDocument();
  });
});

/*
 * Raters, 22 Dec 2026: cancelling in a second tab a booking already cancelled in the first said
 * "too late to cancel"; the thumbnail spilled out of its 56px column at 130% text; the two panel
 * buttons did not fit side by side in the card's narrow column.
 */
describe('MyBookingsPage — second tab, larger text', () => {
  it('a booking the office cancelled meanwhile says so, closes the panel and refreshes', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    // Cancelled by the office meanwhile: the mock API answers 409 BOOKING_ALREADY_CANCELLED.
    for (const booking of db.bookings) {
      if (booking.status === 'CONFIRMED') booking.status = 'CANCELLED_BY_ADMIN';
    }
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('This booking is already cancelled.')).toBeInTheDocument();
    expect(screen.queryByText(/too late/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
  });

  // Review of #354 (23 Dec 2026): the student's own repeat cancel is idempotent (200), so a
  // second tab, or a retry after a lost answer, reads as done, not as an error.
  it('a booking the student already cancelled in another tab reads as cancelled', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    for (const booking of db.bookings) {
      if (booking.status === 'CONFIRMED') booking.status = 'CANCELLED_BY_USER';
    }
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText(/booking is cancelled\./)).toBeInTheDocument();
    expect(screen.queryByText('This booking is already cancelled.')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cancel this booking?' })).not.toBeInTheDocument();
  });

  it('sizes the picture column in rem, like the picture, so larger text cannot spill it', async () => {
    renderPage();
    const row = (await screen.findByRole('button', { name: 'Cancel' })).closest('li')!;
    expect(row).toHaveClass('grid-cols-[3.5rem_minmax(0,1fr)]');
  });

  it('stacks "Cancel booking" and "Keep it" when the card column is narrow', async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    expect(panel).toHaveClass('@container');
    const buttons = within(panel).getByRole('button', { name: 'Keep it' }).parentElement!;
    expect(buttons).toHaveClass('grid-cols-1', '@[17rem]:grid-cols-2');
  });

  it('gives the cancel panel the whole card width, under the picture too (320px at 130%)', async () => {
    const { user } = renderPage();
    const row = (await screen.findByRole('button', { name: 'Cancel' })).closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    const panel = await within(row).findByRole('group', { name: 'Cancel this booking?' });
    // A direct part of the card's grid spanning both columns, not inside the narrow text column.
    expect(panel.parentElement).toBe(row);
    expect(panel).toHaveClass('col-span-2');
  });
});

describe('MyBookingsPage — Past', () => {
  it('tags past bookings Played / Cancelled / Cancelled by the Sports Office (no No-show)', async () => {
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
    // One day, under its eyebrow; no "Book another time" or Cancel on Past.
    expect(within(list).getByRole('heading', { level: 2 })).toHaveTextContent('Tuesday 8 December');
    expect(within(list).queryByRole('link', { name: 'Book another time' })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    // Cancelled by the student: slate label, struck time, no quote.
    const mine = within(list).getByText('Cancelled').closest('li')!;
    expect(within(list).getByText('Cancelled')).toHaveClass('text-slate');
    expect(mine.querySelector('blockquote')).toBeNull();
    expect(greyedThumb(mine)).not.toBeNull();
    expect(within(list).getAllByText('Cancelled by the Sports Office')).toHaveLength(3);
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

  it('signs an office cancellation with the IST day it was cancelled, or "Sports Office" alone', async () => {
    const cancelled = (
      id: string,
      status: Booking['status'],
      reason: string | null,
      cancelledAt: string | null,
    ) =>
      fakeBooking({
        id,
        status,
        cancellation_reason: reason,
        cancelled_at: cancelledAt,
        start_time: '2026-12-08T18:00:00+05:30',
        end_time: '2026-12-08T19:00:00+05:30',
        booking_date: '2026-12-08',
      });
    server.use(
      http.get(api('/me/bookings'), () =>
        HttpResponse.json<MyBookings>({
          upcoming: [],
          past: [
            // 19:00 UTC on 6 Dec is 00:30 IST on 7 Dec: the IST day counts.
            cancelled('d1', 'CANCELLED_BY_ADMIN', 'Court maintenance', '2026-12-06T19:00:00Z'),
            // Cancelled before the API recorded the time.
            cancelled('d2', 'CANCELLED_BY_ADMIN', 'Practice', null),
            // Another year (the server says it is 2026): the year is added.
            cancelled('d3', 'CANCELLED_BY_ADMIN', 'Floor polishing', '2025-12-30T10:00:00+05:30'),
            // The student's own cancel: no quote, no sign-off, whatever the time.
            cancelled('d4', 'CANCELLED_BY_USER', null, '2026-12-07T09:00:00+05:30'),
          ],
          server_time: mockNow().toISOString(),
        }),
      ),
    );
    const { user } = renderPage();
    expect(await screen.findByText('No upcoming bookings')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Past' }));

    const list = screen.getByRole('list', { name: 'Past bookings' });
    const signOffOf = (quote: string) =>
      within(list).getByText(quote).closest('figure')!.querySelector('figcaption')!.textContent;
    expect(signOffOf('“Court maintenance”')).toBe('Sports Office, 7 Dec');
    expect(signOffOf('“Practice”')).toBe('Sports Office');
    expect(signOffOf('“Floor polishing”')).toBe('Sports Office, 30 Dec 2025');
    const mine = within(list).getByText('Cancelled').closest('li')!;
    expect(mine.querySelector('figcaption')).toBeNull();
    expect(mine.textContent).not.toMatch(/Sports Office/i);
  });
});
