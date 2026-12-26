import { focusManager } from '@tanstack/react-query';
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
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
import {
  answerCompanions,
  bookButton,
  byWholeText,
  findBoard,
  findSlotCell,
  freeCell,
  sportTile,
} from './board.testUtils';

/*
 * Attacks on Book a court with the MSW mock backend (persona "Student – approved", mock clock
 * 2:20 PM IST; Badminton Court 1 at 4 PM is available): double submit, rate limits, error
 * bodies that are not JSON, polling in a hidden tab and the grid rolling over at IST midnight.
 */
vi.setConfig({ testTimeout: 20_000 });
// The first test pays for the cold start (modules, sports, then slots); on a busy machine that
// took over 4 s (23 Dec 2026), so keep the suite default of 10 s.
configure({ asyncUtilTimeout: 10_000 });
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

const FOUR_PM = freeCell('4:00 PM', 'Court 1');

function countRequests(method: string, suffix: string) {
  const seen = { count: 0 };
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && new URL(request.url).pathname.endsWith(suffix))
      seen.count += 1;
  });
  return seen;
}

function renderBook(path = '/book') {
  const user = userEvent.setup();
  const queryClient = createTestQueryClient();
  const view = renderRoutes(
    [
      { path: '/book', element: <BookPage /> },
      { path: '/my-bookings', element: <p>My bookings page</p> },
    ],
    { initialPath: path, session: makeSession(makeMe()), queryClient },
  );
  return { user, queryClient, ...view };
}

async function openFourPm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await findSlotCell(FOUR_PM));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, dialog, '0');
  return { dialog, book: bookButton(dialog) };
}

const myConfirmed = () =>
  db.bookings.filter((b) => b.user_id === 'u-student-approved' && b.status === 'CONFIRMED').length;

describe('double submit', () => {
  it('a double click on "Book Court 1, 4–5 PM" sends one POST /bookings and shows "You\'re in!"', async () => {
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

  it('tapping another slot while a booking is on its way does not drop the result', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(api('/bookings'), async () => {
        await gate;
        return undefined; // fall through to the mock backend
      }),
    );
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    // A tap on the board behind the sheet must not reset the booking that is being sent.
    fireEvent.click(await findSlotCell(freeCell('8:00 PM', 'Court 1')));
    release();
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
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
    expect(bookButton(dialog)).toBeEnabled();
    expect(screen.getByRole('dialog', { name: 'Book this court?' })).toBeInTheDocument();
  });
});

describe('429 RATE_LIMITED', () => {
  it('keeps the Book button disabled for Retry-After seconds, then lets the student retry', async () => {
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
    expect(bookButton(dialog)).toBeDisabled();
    server.resetHandlers();
    await waitFor(() => expect(bookButton(dialog)).toBeEnabled(), { timeout: 5_000 });
  });
});

describe('polling (GET /slots every 15 s)', () => {
  it('stops while the tab is hidden and refetches when it is shown again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const slots = countRequests('GET', '/slots');
      renderBook();
      await findSlotCell(FOUR_PM);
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
    expect(
      await screen.findByText(byWholeText('Badminton: limit reached for today')),
    ).toBeInTheDocument();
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
    expect(selectedDay()).toHaveAccessibleName(/^Today \d+ \w+$/);
    expect(
      await screen.findByText(byWholeText('1 Badminton booking left today')),
    ).toBeInTheDocument();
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
    await findSlotCell(FOUR_PM);
    db.sports.find((s) => s.id === 1)!.is_active = false; // a Super admin closes Badminton
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Badminton/ })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
    // The next sport (by name) takes its place, with its own board.
    const board = await findBoard('Basketball');
    expect(sportTile('Basketball')).toHaveAttribute('aria-pressed', 'true');
    expect(within(board).getAllByRole('button').length).toBeGreaterThan(0);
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

    const slot = await findSlotCell(freeCell('4:00 PM', evilCourt));
    expect(sportTile(evilSport)).toHaveTextContent(evilSport);
    await user.click(slot);
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByText(evilSport)).toBeInTheDocument();
    expect(within(dialog).getByText(evilCourt)).toBeInTheDocument();
    await answerCompanions(user, dialog, '0');
    await user.click(bookButton(dialog));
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

describe('closing the sheet while the booking is being sent', () => {
  it.each([
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    [
      'Close',
      async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) =>
        user.click(within(dialog).getByRole('button', { name: 'Close' })),
    ],
  ])(
    '%s waits for the answer, so a booking that went through is never hidden',
    async (_how, close) => {
      // Like Cancel in My bookings (#86): closing mid-request must not drop the answer. The court
      // is booked on the server either way, so the student has to see "You're in!".
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      server.use(
        http.post(api('/bookings'), async () => {
          await gate;
          return undefined; // the mock backend books it
        }),
      );
      const before = myConfirmed();
      const { user } = renderBook();
      const { dialog, book } = await openFourPm(user);
      await user.click(book);
      await close(user, dialog);
      expect(screen.getByRole('dialog', { name: 'Book this court?' })).toBeInTheDocument();
      release();
      expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
      expect(myConfirmed()).toBe(before + 1);

      // And the next booking still works (nothing is left "in flight").
      await user.click(screen.getByRole('button', { name: 'Done' }));
      expect(await findSlotCell('4:00 PM, Yours, Court 1')).toBeInTheDocument();
    },
  );
});

describe('switching sport while the next board is loading', () => {
  it("a tap on the previous sport's board opens nothing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(api('/slots'), async ({ request }) => {
        if (new URL(request.url).searchParams.get('sport_id') === '2') await gate;
        return undefined;
      }),
    );
    const { user } = renderBook();
    await findSlotCell(FOUR_PM);
    await user.click(sportTile('Table tennis'));
    // Badminton's board is still on screen, busy, while Table tennis loads.
    await user.click(screen.getByRole('button', { name: FOUR_PM }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    release();
    expect(await findBoard('Table tennis')).toBeInTheDocument();
  });
});

describe('the daily limit', () => {
  it('after booking, every other available court reads "Limit reached" and opens nothing', async () => {
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    const board = await findBoard();
    expect(
      await screen.findByText(byWholeText('Badminton: limit reached for today')),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(board).queryAllByRole('button', { name: /, Avl, / })).toHaveLength(0),
    );
    const limited = within(board).getByRole('button', {
      name: "7:00 PM, Limit reached, Court 3, you've used your bookings for this sport on this day",
    });
    expect(limited).toHaveAttribute('aria-disabled', 'true');
    await user.click(limited);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('a sport the office added later (no photo, no place)', () => {
  it('still has a tile, a sheet and "You\'re in!", with its initials instead of a photo', async () => {
    db.sports.find((s) => s.id === 1)!.name = 'Kabaddi';
    const { user } = renderBook('/book?sport=1');
    await findBoard('Kabaddi');
    const tile = sportTile('Kabaddi');
    expect(tile.querySelector('img')).toBeNull();
    expect(tile.querySelector('svg')).not.toBeNull();

    const { dialog, book } = await openFourPm(user);
    expect(dialog.querySelector('img')).toBeNull();
    const labels = [...dialog.querySelectorAll('dt')].map((dt) => dt.textContent);
    expect(labels).toEqual(['Sport', 'Court', 'Day', 'Time', 'Booking']);
    expect(
      within(dialog).getByText('Bring your Ahmedabad University ID card.'),
    ).toBeInTheDocument();
    await user.click(book);
    expect(await screen.findByRole('heading', { name: "You're in!" })).toHaveFocus();
    expect(document.querySelector('figure img')).toBeNull();
  });
});

describe('slow and failing networks', () => {
  it('the first load fails: says so with Try again, then shows the board', async () => {
    let fail = true;
    server.use(http.get(api('/slots'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
  });

  it('the sports list fails: says so with Try again and never shows a board', async () => {
    let fail = true;
    server.use(
      http.get(api('/sports'), () =>
        fail ? apiError(503, 'SERVICE_UNAVAILABLE', 'x') : undefined,
      ),
    );
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the sports.")).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await findBoard()).toBeInTheDocument();
  });

  it('a slow booking keeps the button busy and books once', async () => {
    const posts = countRequests('POST', '/bookings');
    server.use(
      http.post(api('/bookings'), async () => {
        await delay(300);
        return undefined;
      }),
    );
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    expect(book).toHaveAttribute('aria-busy', 'true');
    // Busy, not disabled: it keeps focus while it spins (raters A4, 22 Dec 2026).
    expect(book).toHaveAttribute('aria-disabled', 'true');
    expect(book).toHaveFocus();
    expect(book).toHaveAccessibleName('Book Court 1, 4–5 PM');
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts.count).toBe(1);
  });
});

describe('screen reader names on the board', () => {
  it('names the table, every row and column head, and every cell by time, word and court', async () => {
    renderBook();
    const board = await findBoard();
    expect(board).toHaveAccessibleName(
      'Badminton: courts and times. Each cell says whether the slot is available or booked.',
    );
    const heads = within(board).getAllByRole('columnheader');
    // The first head is the court column ("Court", with the Earlier toggle in it).
    expect(heads[0]).toHaveTextContent('Court');
    for (const head of heads.slice(1)) {
      expect(head).toHaveAccessibleName(/^\d{1,2}:\d{2} [AP]M$/);
    }
    const rows = within(board)
      .getAllByRole('rowheader')
      .map((th) => th.textContent);
    for (const cell of within(board).getAllByRole('button', { name: /^\d/ })) {
      const name = cell.getAttribute('aria-label') ?? '';
      expect(name).toMatch(
        /^\d{1,2}:\d{2} [AP]M, (Avl|Booked|Yours|Closed( · .+)?|Limit reached|Over), /,
      );
      expect(rows.some((court) => name.includes(`, ${court}`))).toBe(true);
    }
  });
});

/*
 * Break it (raters, 22 Dec 2026): Android Back closed the installed app from the booking sheet; the
 * 3-minute Undo toast covered the sheet's buttons; focus fell to the page after Done.
 */
describe('Back button, toasts over sheets, focus after Done', () => {
  it('Back closes the confirm sheet and stays on Book; it never books', async () => {
    const { user, router } = renderBook();
    const booked = myConfirmed();
    await openFourPm(user);
    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Book this court?' })).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe('/book');
    expect(myConfirmed()).toBe(booked);
  });

  it('opening and closing the sheet ten times leaves no extra history entries behind', async () => {
    const { user } = renderBook();
    const before = window.history.length;
    const back = vi.spyOn(window.history, 'back');
    for (let round = 0; round < 10; round += 1) {
      const { dialog } = await openFourPm(user);
      await user.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(back).toHaveBeenCalledTimes(round + 1));
    }
    // jsdom keeps forward entries in its count; what matters is one back per entry pushed.
    expect(window.history.length - before).toBeLessThanOrEqual(10);
    back.mockRestore();
  });

  it('Back spam while the sheet is open closes it once and books nothing', async () => {
    const { user, router } = renderBook();
    const booked = myConfirmed();
    await openFourPm(user);
    act(() => {
      window.history.back();
      window.history.back();
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Book this court?' })).not.toBeInTheDocument(),
    );
    expect(myConfirmed()).toBe(booked);
    expect(router.state.location.pathname).toBe('/book');
  });

  it('after booking, the Undo toast shows inside an open Invite sheet above its buttons, never over them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    await screen.findByRole('heading', { name: "You're in!" });
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    const undo = await within(invite).findByRole('button', { name: 'Undo' });
    const slot = undo.closest('[data-toast-slot]');
    expect(slot).not.toBeNull();
    const footer = invite.querySelector('[data-sheet-footer]');
    expect(footer).not.toBeNull();
    expect(footer!.contains(undo)).toBe(false);
    expect(slot!.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Done puts focus back on the booked cell (now "Yours"), not on the page', async () => {
    const { user } = renderBook();
    const { book } = await openFourPm(user);
    await user.click(book);
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, Yours, Court 1/),
    );
  });

  it('Undo from the success page cancels once and goes back to the board', async () => {
    const { user } = renderBook();
    const booked = myConfirmed();
    const { book } = await openFourPm(user);
    await user.click(book);
    await screen.findByRole('heading', { name: "You're in!" });
    expect(myConfirmed()).toBe(booked + 1);
    const undo = screen.getAllByRole('button', { name: /^Undo/ });
    // The toast's Undo and the page's "Undo booking": both work, one cancel.
    await user.click(undo.find((b) => b.textContent?.includes('Undo booking'))!);
    await waitFor(() => expect(myConfirmed()).toBe(booked));
    expect(await findBoard()).toBeInTheDocument();
  });

  it('keeps the confirm sheet open and busy immediately on Book even if a poll turns the slot full', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/bookings'), async () => {
        await gate;
        return undefined;
      }),
    );
    const { user, queryClient } = renderBook();
    const { dialog, book } = await openFourPm(user);
    await user.click(book);
    // Simulate a poll updating the slot to 'full' while the booking request is in flight.
    const cached = queryClient.getQueriesData<{
      venues: { venue_id: number; slots: { start: string; state: string }[] }[];
    }>({
      queryKey: ['slots'],
    });
    for (const [key, data] of cached) {
      if (!data?.venues) continue;
      queryClient.setQueryData(key, {
        ...data,
        venues: data.venues.map((v) =>
          v.venue_id === 1
            ? {
                ...v,
                slots: v.slots.map((s) =>
                  s.start.includes('T16:00') ? { ...s, state: 'full' } : s,
                ),
              }
            : v,
        ),
      });
    }
    expect(dialog).toBeVisible();
    expect(within(dialog).queryByText(/Someone just booked that court/)).not.toBeInTheDocument();
    expect(book).toHaveAttribute('aria-busy', 'true');
    release();
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
  });
});
