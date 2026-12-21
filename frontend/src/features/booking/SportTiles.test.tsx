import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateBookingData, queryKeys } from '@/lib/api';
import type { BookableSport, IsoDate, SlotGrid } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { bookableSport } from '@/mocks/rules';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderWithProviders } from '@/test/utils';
import { SportTiles } from './SportTiles';

/*
 * The "N free" under every sport tile comes from ONE `GET /slots/summary` (it was one `GET /slots`
 * per sport: ten requests on every visit and change of day). The selected sport's tile reads the
 * grid the Book page polls, so it always agrees with the board.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function watchRequests() {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname.replace(/^.*\/api\/v1/, '')}${url.search}`);
  });
  return {
    summary: () => seen.filter((r) => r.startsWith('GET /slots/summary')),
    grids: () => seen.filter((r) => /^GET \/slots(\?|$)/.test(r)),
  };
}

function sports(): BookableSport[] {
  return db.sports
    .filter((s) => s.is_active)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(bookableSport);
}

function renderTiles(props: { selectedId?: number; date?: IsoDate } = {}) {
  const queryClient = createTestQueryClient();
  const list = sports();
  const selectedId = 'selectedId' in props ? props.selectedId : list[0].id;
  const view = renderWithProviders(
    <SportTiles sports={list} selectedId={selectedId} onSelect={() => {}} date={props.date} />,
    { queryClient, session: makeSession(makeMe()) },
  );
  return { queryClient, list, ...view };
}

const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

function summaryOf(rows: Array<[number, number]>, date = mockToday()) {
  return http.get(api('/slots/summary'), () =>
    HttpResponse.json({
      date,
      server_time: `${date}T14:20:00+05:30`,
      sports: rows.map(([sport_id, free_slots]) => ({ sport_id, free_slots })),
    }),
  );
}

describe('SportTiles free counts', () => {
  it('asks GET /slots/summary once for every tile and never GET /slots', async () => {
    const requests = watchRequests();
    const { list } = renderTiles();

    await waitFor(() => expect(screen.getAllByText(/ free$/).length).toBe(list.length));
    expect(requests.summary()).toEqual(['GET /slots/summary']);
    expect(requests.grids()).toEqual([]);
  });

  it('writes "N free", "None free", and nothing for a sport the summary does not name', async () => {
    const [first, second, third] = sports();
    server.use(
      summaryOf([
        [first.id, 12],
        [second.id, 0],
      ]),
    );
    renderTiles({ selectedId: undefined });

    expect(await within(tile(first.name)).findByText('12 free')).toBeInTheDocument();
    expect(within(tile(second.name)).getByText('None free')).toBeInTheDocument();
    expect(within(tile(third.name)).queryByText(/free/)).not.toBeInTheDocument();
  });

  it('shows the selected sport from its polled grid, so the tile agrees with the board', async () => {
    const [first, second] = sports();
    server.use(
      summaryOf([
        [first.id, 9],
        [second.id, 7],
      ]),
    );
    const queryClient = createTestQueryClient();
    const grid: SlotGrid = {
      date: mockToday(),
      server_time: `${mockToday()}T14:20:00+05:30`,
      sport_id: first.id,
      venues: [
        {
          venue_id: 1,
          name: 'Court 1',
          capacity: 1,
          slots: (['open', 'limit', 'full', 'past', 'mine', 'blocked', 'last'] as const).map(
            (state, i) => ({
              start: `${mockToday()}T${String(14 + i).padStart(2, '0')}:00:00+05:30`,
              end: `${mockToday()}T${String(15 + i).padStart(2, '0')}:00:00+05:30`,
              capacity: 1,
              booked_count: 0,
              spots_left: 1,
              state,
              is_mine: state === 'mine',
              my_booking_id: null,
              block_reason: null,
            }),
          ),
        },
      ],
    };
    queryClient.setQueryData(queryKeys.slots.grid(first.id, undefined), grid);
    const requests = watchRequests();
    const list = sports();
    const { rerender } = renderWithProviders(
      <SportTiles sports={list} selectedId={first.id} onSelect={() => {}} date={undefined} />,
      { queryClient, session: makeSession(makeMe()) },
    );

    expect(await within(tile(second.name)).findByText('7 free')).toBeInTheDocument();
    expect(within(tile(first.name)).getByText('3 free')).toBeInTheDocument(); // open, limit, last

    // Another sport picked, its grid not loaded yet: every tile reads the summary meanwhile.
    rerender(
      <SportTiles sports={list} selectedId={second.id} onSelect={() => {}} date={undefined} />,
    );
    expect(await within(tile(first.name)).findByText('9 free')).toBeInTheDocument();
    expect(within(tile(second.name)).getByText('7 free')).toBeInTheDocument();
    // The tiles never fetch a grid themselves (the Book page's useSlots polls the selected one).
    expect(requests.grids()).toEqual([]);
    expect(requests.summary()).toHaveLength(1);
  });

  it('asks once more for another day, with its date', async () => {
    db.settings.advance_booking_days = 3;
    const tomorrow = addDays(mockToday(), 1);
    const requests = watchRequests();
    const { rerender, list, queryClient } = renderTiles();
    await waitFor(() => expect(requests.summary()).toHaveLength(1));

    rerender(
      <SportTiles sports={list} selectedId={list[0].id} onSelect={() => {}} date={tomorrow} />,
    );

    await waitFor(() =>
      expect(requests.summary()).toEqual([
        'GET /slots/summary',
        `GET /slots/summary?date=${tomorrow}`,
      ]),
    );
    expect(requests.grids()).toEqual([]);
    expect(queryClient.getQueryData(queryKeys.slots.summary(tomorrow))).toMatchObject({
      date: tomorrow,
    });
  });

  it('leaves the counts blank when the summary fails, and never falls back to ten grids', async () => {
    server.use(http.get(api('/slots/summary'), () => apiError(500, 'SERVER_ERROR', 'x')));
    const requests = watchRequests();
    const { list } = renderTiles();

    await waitFor(() => expect(requests.summary().length).toBeGreaterThanOrEqual(1));
    // Every tile is still there and can be picked; only the "N free" line is empty.
    expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(list.length - 1);
    expect(screen.queryByText(/ free$/)).not.toBeInTheDocument();
    expect(requests.grids()).toEqual([]);
  });

  it('ignores sports it does not know and never shows a negative count', async () => {
    const [first] = sports();
    server.use(
      summaryOf([
        [first.id, -3],
        [999_999, 5],
      ]),
    );
    renderTiles({ selectedId: undefined });

    expect(await within(tile(first.name)).findByText('None free')).toBeInTheDocument();
    expect(screen.queryByText('5 free')).not.toBeInTheDocument();
  });

  it('refreshes with ONE request after a booking or cancellation', async () => {
    const requests = watchRequests();
    const { queryClient, list } = renderTiles();
    await waitFor(() => expect(screen.getAllByText(/ free$/).length).toBe(list.length));

    await act(() => invalidateBookingData(queryClient));

    await waitFor(() => expect(requests.summary()).toHaveLength(2));
    expect(requests.grids()).toEqual([]);
  });

  it('keeps the summary under the `slots` key, so invalidating slot grids reaches it', () => {
    expect(queryKeys.slots.summary().slice(0, 1)).toEqual(queryKeys.slots.all);
    expect(queryKeys.slots.summary()).toEqual(['slots', 'summary', 'today']);
    expect(queryKeys.slots.summary('2026-12-12')).not.toEqual(queryKeys.slots.summary());
    // A grid key never collides with the summary key (sport ids are numbers or null).
    expect(queryKeys.slots.grid(undefined)).not.toEqual(queryKeys.slots.summary());
  });
});
