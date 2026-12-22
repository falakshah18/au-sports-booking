import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SlotGrid, SlotSummary } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { buildSlotGrid } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import BookPage from './BookPage';
import { sportTile } from './board.testUtils';

/*
 * Break-it tests for the sport tiles' free counts (`GET /slots/summary`, 22 Dec 2026). The summary
 * is not polled: only the selected sport's grid is, every 15 s. When that poll brings the next day
 * (IST midnight while the page is open), the tiles of the other sports must not keep yesterday's
 * counts beside today's board.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function countRequests(method: string, path: string) {
  const seen = { count: 0 };
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && new URL(request.url).pathname.endsWith(path)) seen.count += 1;
  });
  return seen;
}

describe('picking another day', () => {
  afterEach(() => server.events.removeAllListeners());

  it('asks for that day once: one summary, one grid, one quota, and My bookings not again', async () => {
    // Both the app and the mock backend allow 3 days ahead.
    db.settings.advance_booking_days = 3;
    const me = makeMe();
    const queryClient = createTestQueryClient();
    const user = userEvent.setup();
    renderRoutes([{ path: '/book', element: <BookPage /> }], {
      initialPath: '/book',
      session: makeSession({ ...me, settings: { ...me.settings, advance_booking_days: 3 } }),
      queryClient,
    });
    await waitFor(() => expect(sportTile('Basketball')).toHaveTextContent(/free/));
    await screen.findByRole('table', { name: /^Badminton: courts and times/ });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const summary = countRequests('GET', '/slots/summary');
    const slots = countRequests('GET', '/slots');
    const quota = countRequests('GET', '/me/quota/today');
    const myBookings = countRequests('GET', '/me/bookings');
    const tomorrow = addDays(mockToday(), 1);
    const strip = screen.getByRole('group', { name: 'Day' });
    await user.click(
      within(strip)
        .getAllByRole('button')
        .find((b) => b.getAttribute('data-date') === tomorrow)!,
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { pressed: true }),
      ).toHaveAttribute('data-date', tomorrow),
    );
    await waitFor(() => expect(queryClient.getQueryData(['slots', 1, tomorrow])).toBeDefined());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect({
      summary: summary.count,
      slots: slots.count,
      quota: quota.count,
      myBookings: myBookings.count,
    }).toEqual({ summary: 1, slots: 1, quota: 1, myBookings: 0 });
  });
});

describe('IST midnight with the Book page open', () => {
  it("the other sports' tiles move to the new day with the polled grid", async () => {
    const today = mockToday();
    const tomorrow = addDays(today, 1);
    let day = today;
    const ananya = () => db.users.find((u) => u.id === 'u-student-approved')!;
    const serverTime = () =>
      day === today ? `${today}T23:59:50+05:30` : `${tomorrow}T00:00:05+05:30`;
    server.use(
      http.get(api('/slots'), ({ request }) => {
        const sportId = Number(new URL(request.url).searchParams.get('sport_id'));
        const grid = buildSlotGrid(ananya(), sportId, day) as SlotGrid;
        return HttpResponse.json({ ...grid, server_time: serverTime() });
      }),
      // Just before midnight every hour of the day is over; just after it, a new day is free.
      http.get(api('/slots/summary'), () =>
        HttpResponse.json<SlotSummary>({
          date: day,
          server_time: serverTime(),
          sports: db.sports
            .filter((s) => s.is_active)
            .map((s) => ({ sport_id: s.id, free_slots: day === today ? 0 : 7 })),
        }),
      ),
    );
    const queryClient = createTestQueryClient();
    renderRoutes([{ path: '/book', element: <BookPage /> }], {
      initialPath: '/book',
      session: makeSession(makeMe()),
      queryClient,
    });
    const selectedDay = () =>
      within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { pressed: true });
    await waitFor(() => expect(sportTile('Basketball')).toHaveTextContent('None free'));
    await waitFor(() => expect(selectedDay()).toHaveAttribute('data-date', today));

    day = tomorrow;
    // The 15 s poll: only the selected sport's grid is refetched, never the summary.
    await act(() =>
      queryClient.refetchQueries({
        predicate: (query) => query.queryKey[0] === 'slots' && query.queryKey[1] !== 'summary',
      }),
    );
    await waitFor(() => expect(selectedDay()).toHaveAttribute('data-date', tomorrow));
    await waitFor(() => expect(sportTile('Basketball')).toHaveTextContent('7 free'));
  });
});
