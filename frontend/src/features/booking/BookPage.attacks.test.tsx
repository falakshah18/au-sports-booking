import { focusManager } from '@tanstack/react-query';
import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api';
import type { Quota, SlotGrid } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { buildQuota, buildSlotGrid } from '@/mocks/rules';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import BookPage from './BookPage';
import { formatLongDay } from './bookingUtils';
import { byWholeText, findCourtCell, findHourRow } from './hourList.testUtils';

/*
 * Attacks on Book a court with the MSW mock backend (persona "Student – approved", mock clock
 * 2:20 PM IST; Badminton Court 1 at 4 PM is free): double submit, rate limits, error
 * bodies that are not JSON, polling in a hidden tab and the grid rolling over at IST midnight.
 */
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 4_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  focusManager.setFocused(undefined);
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const FOUR_PM = '4:00 PM, Court 1, Free, book the whole court';

function countRequests(method: string, suffix: string) {
  const seen = { count: 0 };
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && new URL(request.url).pathname.endsWith(suffix))
      seen.count += 1;
  });
  return seen;
}

function renderBook() {
  const user = userEvent.setup();
  const queryClient = createTestQueryClient();
  const view = renderRoutes(
    [
      { path: '/book', element: <BookPage /> },
      { path: '/my-bookings', element: <p>My bookings page</p> },
    ],
    { initialPath: '/book', session: makeSession(makeMe()), queryClient },
  );
  return { user, queryClient, ...view };
}

async function openFourPm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await findCourtCell(FOUR_PM, user));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  return { dialog, book: within(dialog).getByRole('button', { name: 'Book the court' }) };
}

const myConfirmed = () =>
  db.bookings.filter((b) => b.user_id === 'u-student-approved' && b.status === 'CONFIRMED').length;

describe('double submit', () => {
  it('a double click on "Book the court" sends one POST /bookings and shows "You\'re in!"', async () => {
    const posts = countRequests('POST', '/bookings');
    const before = myConfirmed();
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.dblClick(book);
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts.count).toBe(1);
    expect(myConfirmed()).toBe(before + 1);
    expect(screen.queryByText('You already booked a court at this time.')).not.toBeInTheDocument();
  });

  it('Enter pressed twice on the focused button sends one POST /bookings', async () => {
    const posts = countRequests('POST', '/bookings');
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    book.focus();
    await user.keyboard('{Enter}{Enter}');
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts.count).toBe(1);
  });

  it('clicks while the first request is still in flight are ignored', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const posts = countRequests('POST', '/bookings');
    server.use(
      http.post(api('/bookings'), async () => {
        await gate;
        return undefined; // fall through to the mock backend
      }),
    );
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    await user.click(book);
    await user.click(book);
    release();
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts.count).toBe(1);
  });
});

describe('error bodies that are not JSON keep the student in the sheet to retry', () => {
  it.each([
    ['nginx 502 HTML', () => new HttpResponse('<html>502 Bad Gateway</html>', { status: 502 })],
    ['empty 500', () => new HttpResponse(null, { status: 500 })],
    ['truncated JSON 409', () => new HttpResponse('{"error_code": "SLOT_', { status: 409 })],
  ])('%s', async (_name, respond) => {
    server.use(http.post(api('/bookings'), respond));
    const { user } = renderBook();
    const { dialog, book } = await openFourPm(user);
    await user.click(book);
    expect(await within(dialog).findByText(/Something went wrong/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Book the court' })).toBeEnabled();
    expect(screen.getByRole('dialog', { name: 'Book this court?' })).toBeInTheDocument();
  });
});

describe('429 RATE_LIMITED', () => {
  it('keeps "Book the court" disabled for Retry-After seconds, then lets the student retry', async () => {
    server.use(
      http.post(api('/bookings'), () =>
        HttpResponse.json(
          { error_code: 'RATE_LIMITED', message: 'Slow down.' },
          { status: 429, headers: { 'Retry-After': '2' } },
        ),
      ),
    );
    const { user } = renderBook();
    const { dialog, book } = await openFourPm(user);
    await user.click(book);
    expect(await within(dialog).findByText(/Too many tries/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Book the court' })).toBeDisabled();
    server.resetHandlers();
    await waitFor(
      () => expect(within(dialog).getByRole('button', { name: 'Book the court' })).toBeEnabled(),
      { timeout: 5_000 },
    );
  });
});

describe('polling (GET /slots every 15 s)', () => {
  it('stops while the tab is hidden and refetches when it is shown again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const slots = countRequests('GET', '/slots');
      renderBook();
      await findHourRow('4:00 PM');
      const first = slots.count;
      await act(() => vi.advanceTimersByTimeAsync(15_500));
      await waitFor(() => expect(slots.count).toBe(first + 1));

      act(() => focusManager.setFocused(false));
      const hidden = slots.count;
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(slots.count).toBe(hidden);

      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(slots.count).toBe(hidden + 1));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('IST midnight', () => {
  it('when a poll brings the next day, the quota card is refreshed for that day too', async () => {
    const today = mockToday();
    const tomorrow = addDays(today, 1);
    let day = today;
    const ananya = () => db.users.find((u) => u.id === 'u-student-approved')!;
    server.use(
      http.get(api('/slots'), ({ request }) => {
        const sportId = Number(new URL(request.url).searchParams.get('sport_id'));
        const grid = buildSlotGrid(ananya(), sportId, day) as SlotGrid;
        return HttpResponse.json({
          ...grid,
          server_time: day === today ? `${today}T23:59:50+05:30` : `${tomorrow}T00:00:05+05:30`,
        });
      }),
      http.get(api('/me/quota/today'), () => {
        const quota: Quota = buildQuota(ananya(), day);
        // Yesterday's badminton booking was used up; the new day starts fresh.
        if (day === today)
          quota.sports = quota.sports.map((s) => ({ ...s, used: s.limit, remaining: 0 }));
        return HttpResponse.json(quota);
      }),
    );
    const { queryClient } = renderBook();
    const selectedDay = () =>
      within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { pressed: true });
    await waitFor(() => expect(selectedDay()).toHaveAttribute('data-date', today));
    expect(await screen.findByText(byWholeText('Limit reached for today'))).toBeInTheDocument();
    // Today's grid must be on screen before midnight passes (the day strip and the quota line
    // can show before it): otherwise the first grid already answers for tomorrow and there is no
    // day change to see.
    await waitFor(() =>
      expect(
        queryClient
          .getQueriesData<SlotGrid>({ queryKey: queryKeys.slots.all })
          .some(([, grid]) => grid?.date === today),
      ).toBe(true),
    );

    day = tomorrow; // midnight passes; the next poll returns the new day
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    await waitFor(() => expect(selectedDay()).toHaveAttribute('data-date', tomorrow));
    expect(selectedDay()).toHaveAccessibleName(/^Today, /);
    expect(await screen.findByText(byWholeText('You can book 1 more today'))).toBeInTheDocument();
  });

  it('a grid that cannot load at all (a day now outside the window) offers Try again', async () => {
    server.use(http.get(api('/slots'), () => apiError(400, 'INVALID_WINDOW', 'x')));
    renderBook();
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('the sport is closed while the page is open', () => {
  it('the next poll (404) drops it and shows another sport instead of a stale grid', async () => {
    const { queryClient } = renderBook();
    await findHourRow('4:00 PM');
    db.sports.find((s) => s.id === 1)!.is_active = false; // a Super admin closes Badminton
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Badminton' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Table tennis' }),
    ).toBeInTheDocument();
    expect(
      (await screen.findAllByRole('button', { name: /^\d+:00 [AP]M, .* tables free$/ })).length,
    ).toBeGreaterThan(0);
  });
});

describe('double Undo', () => {
  it('a double click on Undo cancels once and never says it is too late', async () => {
    const cancels = countRequests('POST', '/cancel');
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    await screen.findByRole('heading', { name: "You're in!" });
    await user.dblClick(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/^Booking undone\./)).toBeInTheDocument();
    expect(cancels.count).toBe(1);
    expect(screen.queryByText("It's too late to cancel this booking yourself.")).toBeNull();
  });
});

describe('hostile sport and court names', () => {
  it('render as text on the board, in the confirm sheet and on the invite card', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    const evilSport = '<img src=x onerror="alert(1)">';
    const evilCourt = '<script>alert("court")</script>';
    db.sports.find((s) => s.id === 1)!.name = evilSport;
    db.venues.find((v) => v.id === 1)!.name = evilCourt;
    const { user } = renderBook();

    const slot = await findCourtCell(`4:00 PM, ${evilCourt}, Free, book the whole court`, user);
    await user.click(slot);
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByText(evilSport)).toBeInTheDocument();
    expect(within(dialog).getByText(evilCourt)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
    await screen.findByRole('heading', { name: "You're in!" });

    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    expect(
      within(invite).getByText(
        (text) =>
          text.startsWith(
            `Let's play ${evilSport}! I've booked ${evilCourt} for ${formatLongDay(mockToday())}, 4:00 – 5:00 PM. See you there. ${window.location.origin}/invite?venue=`,
          ),
        { selector: 'p' },
      ),
    ).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    vi.mocked(console.error).mockRestore();
  });
});
