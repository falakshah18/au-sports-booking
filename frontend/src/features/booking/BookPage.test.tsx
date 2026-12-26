import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api';
import { createQueryClient } from '@/lib/queryClient';
import type { Me } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setSimulateRace } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import BookPage from './BookPage';
import {
  answerCompanions,
  bookButton,
  bookedCell,
  byWholeText,
  findBoard,
  findSlotCell,
  freeCell,
  sportTile,
} from './board.testUtils';

/*
 * Runs against the real mock backend (MSW): persona "Student – approved" (Ananya), mock clock
 * Fri 11 Dec, 2:20 PM IST. One booking takes the whole court. Badminton has 5 courts; today:
 *   Court 1  2 PM Booked · 3 PM Booked · 4 PM Avl · 5 PM Booked · 6 PM Practice · 7 PM Booked · 8 PM Avl
 *   Court 2  2 PM Booked · 3 PM Avl   · 4 PM Avl · 5 PM Booked · 6 PM Practice · 7 PM Avl   · 8 PM Avl
 *   Court 3  2 PM Booked · 3 PM Booked · 4 PM Booked · 5 PM Avl · 6 PM Booked · 7 PM Avl   · 8 PM Avl
 *   Court 4  2 PM Avl (a walk-in) · then Booked until 8 PM Avl
 *   Court 5  2 PM Avl · 3 PM Booked · 4 PM Avl · 5 PM Booked · 6 PM Booked · 7 PM Avl · 8 PM Avl
 * 8 AM to 1 PM are over. Ananya has Table tennis, Table 1 at 5 PM, her one booking there today.
 * Every screen shows the courts × times board (phones scroll it sideways).
 */
// Multi-step flows against the mock backend; give them room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 4_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function renderBook(path = '/book', me: Me = makeMe(), queryClient = createTestQueryClient()) {
  const user = userEvent.setup();
  const view = renderRoutes(
    [
      { path: '/book', element: <BookPage /> },
      { path: '/my-bookings', element: <p>My bookings page</p> },
    ],
    { initialPath: path, session: makeSession(me), queryClient },
  );
  return { user, queryClient, ...view };
}

function desktop() {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('min-width: 1024px'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

const FOUR_PM = freeCell('4:00 PM', 'Court 1');
const at = (hhmm: string) => encodeURIComponent(`${mockToday()}T${hhmm}:00+05:30`);
const pressedDay = () =>
  within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { pressed: true });

async function openSheet(user: ReturnType<typeof userEvent.setup>, name = FOUR_PM) {
  await user.click(await findSlotCell(name));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, dialog, '0');
  return dialog;
}

describe('BookPage — the board (S05)', () => {
  it('shows every court and hour in words, folds the hours that are over and writes the quota', async () => {
    const { user } = renderBook();
    const board = await findBoard('Badminton');

    // Courts are the rows, in order; the hours are the columns ("4 PM", read as "4:00 PM").
    expect(
      within(board)
        .getAllByRole('rowheader')
        .map((th) => th.textContent),
    ).toEqual(['Court 1', 'Court 2', 'Court 3', 'Court 4', 'Court 5']);
    const fourPm = within(board).getByRole('columnheader', { name: '4:00 PM' });
    expect(fourPm).toHaveTextContent(/^4 PM$/);

    expect(
      within(board).getByRole('button', { name: bookedCell('2:00 PM', 'Court 1') }),
    ).toHaveAttribute('aria-disabled', 'true');
    // A walk-in time that has started but is still bookable reads plain "Avl".
    expect(
      within(board).getByRole('button', { name: freeCell('2:00 PM', 'Court 4') }),
    ).not.toHaveAttribute('aria-disabled');
    expect(within(board).getByRole('button', { name: FOUR_PM })).toHaveTextContent(/^Avl$/);
    // Closed: the reason on a second line under "Closed".
    const practice = within(board).getByRole('button', {
      name: '6:00 PM, Closed · Practice, Court 1',
    });
    expect(practice).toHaveAttribute('aria-disabled', 'true');
    expect(practice.querySelector('[data-status]')?.textContent).toBe('Closed\nPractice');

    // The quota line, the venue line and today in the day strip.
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toBeInTheDocument();
    expect(screen.getByText(byWholeText('1 Badminton booking left today'))).toBeInTheDocument();
    expect(screen.getByText('University Centre, Level 1')).toBeInTheDocument();
    expect(screen.getByText(byWholeText('5 courts · 15 Avl', 'SPAN'))).toBeInTheDocument();
    expect(pressedDay()).toHaveAccessibleName(/^Today \d+ \w+$/);

    // Whole-court bookings: never spots, players or "N left" on a slot.
    expect(board.textContent).not.toMatch(/spots?\b|\d+ left|players?/i);
    for (const button of within(board).getAllByRole('button')) {
      expect(button.getAttribute('aria-label') ?? '').not.toMatch(/spot|left|last/i);
    }

    // Hours that are over fold behind "Earlier"; they are words, not bookable.
    expect(within(board).queryByRole('columnheader', { name: '8:00 AM' })).not.toBeInTheDocument();
    const earlier = within(board).getByRole('button', { name: 'Earlier times (6)' });
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    await user.click(earlier);
    expect(within(board).getByRole('columnheader', { name: '8:00 AM' })).toBeInTheDocument();
    expect(within(board).getByRole('button', { name: '8:00 AM, Over, Court 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    const hide = within(board).getByRole('button', { name: 'Hide earlier times' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    await user.click(hide);
    expect(within(board).queryByRole('columnheader', { name: '8:00 AM' })).not.toBeInTheDocument();
  });

  it('Table tennis: Ananya has 5 PM on Table 1, so the rest says "Limit reached"', async () => {
    const { user } = renderBook();
    await findBoard('Badminton');
    await user.click(sportTile('Table tennis'));
    const board = await findBoard('Table tennis');
    expect(sportTile('Table tennis')).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(board).getByRole('button', { name: '5:00 PM, Yours, Table 1' }),
    ).not.toHaveAttribute('aria-disabled');
    expect(
      within(board).getByRole('button', {
        name: "4:00 PM, Limit reached, Table 2, you've used your bookings for this sport on this day",
      }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(
      screen.getByText(byWholeText('Table tennis: limit reached for today')),
    ).toBeInTheDocument();
    // The courts are called tables; limit cells are still free courts, so they count.
    expect(screen.getByText(byWholeText('2 tables · 7 Avl', 'SPAN'))).toBeInTheDocument();
  });

  it('the note under the board merges closures, gives the slot length and says how to book', async () => {
    renderBook();
    await findBoard();
    expect(
      screen.getByText(
        (_text, element) =>
          element?.tagName === 'P' &&
          element.textContent ===
            'Court 1 and Court 2 are closed 6:00 – 7:00 PM for practice. Each slot is one hour. Choose an available time to book it.',
      ),
    ).toBeInTheDocument();
  });

  it('marks the cell "Selected" (with a check) while its sheet is open', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user, freeCell('7:00 PM', 'Court 3'));
    const selected = document.querySelector('[data-state="selected"]');
    expect(selected).toHaveTextContent(/^Selected$/);
    expect(selected).toHaveAttribute('aria-label', '7:00 PM, Selected, Court 3');
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(selected?.querySelector('svg')).not.toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.querySelector('[data-state="selected"]')).toBeNull();
    // Focus goes back to the cell that opened the sheet.
    expect(screen.getByRole('button', { name: freeCell('7:00 PM', 'Court 3') })).toHaveFocus();
  });

  it('booked, closed, over and limit cells open nothing; "Yours" opens My bookings', async () => {
    const { user } = renderBook();
    const board = await findBoard();
    await user.click(within(board).getByRole('button', { name: bookedCell('3:00 PM', 'Court 1') }));
    await user.click(
      within(board).getByRole('button', { name: '6:00 PM, Closed · Practice, Court 2' }),
    );
    await user.click(within(board).getByRole('button', { name: 'Earlier times (6)' }));
    await user.click(within(board).getByRole('button', { name: '1:00 PM, Over, Court 5' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(sportTile('Table tennis'));
    const tables = await findBoard('Table tennis');
    await user.click(
      within(tables).getByRole('button', {
        name: "8:00 PM, Limit reached, Table 2, you've used your bookings for this sport on this day",
      }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(within(tables).getByRole('button', { name: '5:00 PM, Yours, Table 1' }));
    expect(await screen.findByText('My bookings page')).toBeInTheDocument();
  });
});

describe('BookPage — "Change" in the confirm sheet', () => {
  it('closes the sheet and focuses the control it names (time and court: the slot cell)', async () => {
    const { user } = renderBook();
    await findSlotCell(FOUR_PM);

    for (const [link, focused] of [
      ['Change time', () => screen.getByRole('button', { name: FOUR_PM })],
      ['Change court', () => screen.getByRole('button', { name: FOUR_PM })],
      ['Change day', pressedDay],
      ['Change sport', () => sportTile('Badminton')],
    ] as const) {
      const dialog = await openSheet(user);
      await user.click(within(dialog).getByRole('button', { name: link }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(focused()).toHaveFocus());
    }
  });
});

describe('BookPage — ?date= (Book another time from My bookings)', () => {
  function withWindow(days: number) {
    const me = makeMe();
    db.settings.advance_booking_days = days;
    return { ...me, settings: { ...me.settings, advance_booking_days: days } };
  }

  it('opens the sport on that day when the day is inside the booking window', async () => {
    const tomorrow = addDays(mockToday(), 1);
    renderBook(`/book?sport=2&date=${tomorrow}`, withWindow(3));
    await findBoard('Table tennis');
    expect(pressedDay()).toHaveAttribute('data-date', tomorrow);
    expect(sportTile('Table tennis')).toHaveAttribute('aria-pressed', 'true');
    // Tomorrow's quota, said with tomorrow's date, for the sport (the limit is per sport).
    expect(
      await screen.findByText(byWholeText('1 Table tennis booking left on Sat 12 Dec')),
    ).toBeInTheDocument();
  });

  it.each([
    ['outside the window', () => addDays(mockToday(), 5)],
    ['in the past', () => addDays(mockToday(), -1)],
    ['not a real date', () => '2026-02-30'],
    ['not a date', () => 'tomorrow'],
  ])('ignores a date %s and shows today', async (_why, date) => {
    renderBook(`/book?sport=1&date=${encodeURIComponent(date())}`, withWindow(3));
    await findBoard('Badminton');
    expect(pressedDay()).toHaveAttribute('data-date', mockToday());
    expect(
      await screen.findByText(byWholeText('1 Badminton booking left today')),
    ).toBeInTheDocument();
  });

  it('still opens a valid ?date= after server_time arrives when the device clock is behind', async () => {
    const serverToday = mockToday();
    const wanted = addDays(serverToday, 2); // valid for server [today..today+3]
    const realDateNow = Date.now;
    const skewedMs = Date.parse(`${addDays(serverToday, -4)}T12:00:00+05:30`);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(skewedMs);
    server.use(
      http.get(api('/slots'), ({ request }) => {
        const requestedDate = new URL(request.url).searchParams.get('date') ?? serverToday;
        if (requestedDate < serverToday || requestedDate > addDays(serverToday, 3)) {
          return apiError(400, 'INVALID_WINDOW', 'Outside booking window');
        }
        return HttpResponse.json({
          date: requestedDate,
          sport_id: Number(new URL(request.url).searchParams.get('sport_id')),
          server_time: `${serverToday}T14:20:00+05:30`,
          venues: [
            {
              venue_id: 5,
              name: 'Table 1',
              slots: [
                {
                  start: `${requestedDate}T16:00:00+05:30`,
                  end: `${requestedDate}T17:00:00+05:30`,
                  state: 'open',
                  spots_left: 1,
                },
              ],
            },
          ],
        });
      }),
    );
    try {
      renderBook(`/book?sport=2&date=${wanted}`, withWindow(3));
      await findBoard('Table tennis');
      await waitFor(() => expect(pressedDay()).toHaveAttribute('data-date', wanted));
    } finally {
      spy.mockRestore();
      expect(Date.now).toBe(realDateNow);
    }
  });

  it('falls back to server today when a skewed device clock sends an out-of-window ?date=', async () => {
    const serverToday = mockToday();
    const beyond = addDays(serverToday, 4); // outside server [today..today+3]
    const skewedMs = Date.parse(`${addDays(serverToday, 2)}T12:00:00+05:30`);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(skewedMs);
    server.use(
      http.get(api('/slots'), ({ request }) => {
        const requestedDate = new URL(request.url).searchParams.get('date') ?? serverToday;
        if (requestedDate < serverToday || requestedDate > addDays(serverToday, 3)) {
          return apiError(400, 'INVALID_WINDOW', 'Outside booking window');
        }
        return HttpResponse.json({
          date: requestedDate,
          sport_id: Number(new URL(request.url).searchParams.get('sport_id')),
          server_time: `${serverToday}T14:20:00+05:30`,
          venues: [
            {
              venue_id: 1,
              name: 'Court 1',
              slots: [
                {
                  start: `${requestedDate}T16:00:00+05:30`,
                  end: `${requestedDate}T17:00:00+05:30`,
                  state: 'open',
                  spots_left: 1,
                },
              ],
            },
          ],
        });
      }),
    );
    try {
      renderBook(`/book?sport=1&date=${beyond}`, withWindow(3));
      await findBoard('Badminton');
      await waitFor(() => expect(pressedDay()).toHaveAttribute('data-date', serverToday));
      expect(screen.queryByText("We couldn't load the times.")).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it('does not override a sport switch made before the first server_time reply', async () => {
    const serverToday = mockToday();
    const wanted = addDays(serverToday, 2);
    const skewedMs = Date.parse(`${addDays(serverToday, -4)}T12:00:00+05:30`);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(skewedMs);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstSlots = true;
    server.use(
      http.get(api('/slots'), async ({ request }) => {
        const url = new URL(request.url);
        const requestedDate = url.searchParams.get('date') ?? serverToday;
        const sportId = Number(url.searchParams.get('sport_id'));
        if (firstSlots) {
          firstSlots = false;
          await gate;
        }
        return HttpResponse.json({
          date: requestedDate,
          sport_id: sportId,
          server_time: `${serverToday}T14:20:00+05:30`,
          venues: [
            {
              venue_id: sportId === 2 ? 5 : 1,
              name: sportId === 2 ? 'Table 1' : 'Court 1',
              slots: [
                {
                  start: `${requestedDate}T16:00:00+05:30`,
                  end: `${requestedDate}T17:00:00+05:30`,
                  state: 'open',
                  spots_left: 1,
                },
              ],
            },
          ],
        });
      }),
    );
    try {
      const user = userEvent.setup();
      renderBook(`/book?sport=1&date=${wanted}`, withWindow(3));
      const ttTile = await screen.findByRole('button', { name: /Table tennis/ });
      await user.click(ttTile);
      release();
      await findBoard('Table tennis');
      expect(pressedDay()).toHaveAttribute('data-date', serverToday);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('BookPage — tablets (640-1023 px)', () => {
  it("show the day's bookings and the colour key under the board, not a half-empty page", async () => {
    // From 640px: a Galaxy Tab S4 held upright is 712px wide (raters, 22 Dec 2026).
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query.includes('min-width: 640px'),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    renderBook();
    const board = await findBoard();
    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    expect(within(rail).getByRole('region', { name: 'What the times mean' })).toBeInTheDocument();
    expect(board.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('BookPage — the page column (review of #354, student-10)', () => {
  it('is the centred column My bookings and Profile use, and starts at the left on a desktop', async () => {
    // 768-1023 px (an iPad upright): without it "Book a court" started 20px in while the other
    // tabs' titles started about 69px in, so the title jumped sideways between the tabs.
    renderBook();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Book a court' });
    const column = heading.closest('header')!.parentElement!;
    // My bookings and Profile: `mx-auto max-w-2xl lg:mx-0`.
    expect(column).toHaveClass('mx-auto', 'max-w-2xl', 'lg:mx-0');
    // A desktop uses the whole width for the board and the rail.
    expect(column).toHaveClass('lg:max-w-none');
  });

  it('keeps the quota directly below the title on every screen width (24 Dec 2026)', async () => {
    renderBook();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Book a court' });
    const header = heading.closest('header')!;
    // No side-by-side title row: the quota is a second header line, left aligned below the title.
    expect(header).not.toHaveClass('flex');
    expect(header).not.toHaveClass('flex-wrap');
    const quota = await within(header).findByText(byWholeText('1 Badminton booking left today'));
    expect(quota).toHaveClass('mt-1', 'text-left');
    expect(quota.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
});

describe('BookPage — phones need no colour key', () => {
  it('writes the state in every cell instead of a separate key', async () => {
    renderBook();
    await findSlotCell(FOUR_PM);
    expect(screen.queryByRole('region', { name: 'What the times mean' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    for (const cell of document.querySelectorAll('[data-state]')) {
      expect(cell.querySelector('[data-status]')?.textContent).toMatch(
        /^(Avl|Selected|Booked|Closed(\n.+)?|Yours|Limit reached|Over)$/,
      );
    }
  });
});

describe('BookPage — day strip', () => {
  it('shows 7 days and dims the ones outside the booking window as "not open yet"', async () => {
    renderBook();
    await findBoard();
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
    expect(days).toHaveLength(7);
    // advance_booking_days is 0 in the mock: only today is open. The selected day is an ink chip.
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');
    expect(days[0]).toHaveClass('bg-ink', 'text-white');
    for (const day of days.slice(1)) {
      expect(day).toHaveAttribute('aria-disabled', 'true');
      expect(day).not.toHaveClass('bg-ink');
      expect(day).toHaveAccessibleName(/^\w{3} \d+ \w+, not open yet$/);
    }
  });

  it('picking another day loads that day and moves the selection', async () => {
    const tomorrow = addDays(mockToday(), 1);
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/slots')) asked.push(url.searchParams.get('date') ?? 'today');
    });
    // Both the app and the mock backend allow 3 days ahead.
    const me = makeMe();
    db.settings.advance_booking_days = 3;
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, advance_booking_days: 3 },
    });
    await findBoard();
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
    expect(days.slice(0, 4).every((day) => !day.hasAttribute('aria-disabled'))).toBe(true);
    expect(days[4]).toHaveAttribute('aria-disabled', 'true');

    // A day not open yet does nothing.
    await user.click(days[5]);
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');

    await user.click(days[1]);
    expect(days[1]).toHaveAttribute('aria-pressed', 'true');
    expect(days[0]).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(asked).toContain(tomorrow));
    expect(
      await screen.findByText(byWholeText(/^1 .+ booking left on Sat 12 Dec$/)),
    ).toBeInTheDocument();
    // Tomorrow nothing is over yet, so there is nothing to fold.
    expect(screen.queryByRole('button', { name: /^Earlier times/ })).not.toBeInTheDocument();
  });

  it("a tap on the old day's board while the new day is loading opens nothing", async () => {
    // The previous day's board stays on screen (greyed, aria-busy) until the new one arrives; a
    // tap on it would book a court on the wrong day.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const tomorrow = addDays(mockToday(), 1);
    server.use(
      http.get(api('/slots'), async ({ request }) => {
        if (new URL(request.url).searchParams.get('date') === tomorrow) await gate;
        return undefined; // the mock backend answers
      }),
    );
    const me = makeMe();
    db.settings.advance_booking_days = 3;
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, advance_booking_days: 3 },
    });
    await findSlotCell(FOUR_PM);
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
    await user.click(days[1]);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: FOUR_PM }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    expect(
      await screen.findByText(byWholeText(/^1 .+ booking left on Sat 12 Dec$/)),
    ).toBeInTheDocument();
  });
});

describe('BookPage — booking (S06, S07)', () => {
  it('confirms with the details written out, shows "You\'re in!" and undoes within the grace window', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user);

    expect(within(dialog).getByText('Check and confirm')).toBeInTheDocument();
    expect(within(dialog).getByText('Badminton')).toBeInTheDocument();
    expect(within(dialog).getByText('Court 1')).toBeInTheDocument();
    expect(within(dialog).getByText('Today, Fri 11 Dec')).toBeInTheDocument();
    expect(within(dialog).getByText('4:00 – 5:00 PM')).toBeInTheDocument();
    expect(
      within(dialog).getByText('The whole court, for you and your friends'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('Bring your Ahmedabad University ID card.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/This uses your 1 booking today\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/already started/)).not.toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/spot|arrive|\d+ of \d+|\bAU\b/i);
    // The cancel window is on the My bookings row, not in the sheet.
    expect(within(dialog).queryByText(/Cancel until/)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Book Court 1, 4–5 PM' }));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toHaveFocus();
    // The quota known when booking: 1 a day, so that was the day's booking.
    expect(
      screen.getByText('The whole court is yours. That was your only booking today.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Booked. Undo within 3 min')).toBeInTheDocument();

    // Invite friends: a card and a message with the invite link (no Web Share API in jsdom).
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    expect(
      within(invite).getByRole('figure', { name: /^Invite card: Badminton, Court 1, / }),
    ).toBeInTheDocument();
    await user.click(await within(invite).findByRole('button', { name: 'Copy message' }));
    expect(await screen.findByText('Message copied')).toBeInTheDocument();
    const copied = await navigator.clipboard.readText();
    const [sentence, link, ...rest] = copied.split('\n');
    expect(sentence).toBe(
      "Let's play Badminton! I've booked Court 1 for Friday 11 December, 4:00 – 5:00 PM. See you there.",
    );
    expect(rest).toEqual([]);
    // The invite link: this app's /invite page for the court and start, nothing else (ADR-018).
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe(`${window.location.origin}/invite`);
    expect([...url.searchParams.keys()]).toEqual(['venue', 'start']);
    expect(new Date(url.searchParams.get('start')!).toISOString()).toBe(
      new Date('2026-12-11T16:00:00+05:30').toISOString(),
    );
    await user.click(within(invite).getByRole('button', { name: 'Close' }));
    vi.mocked(console.error).mockRestore();

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    // "You're in!" makes way for the board, where the court is available again.
    expect(await findSlotCell(FOUR_PM)).not.toHaveAttribute('aria-disabled');
  });

  /*
   * Review of #354 (student-1): the toast's Undo kept the closure of the render where Book was
   * tapped, when "You're in!" was not showing yet, so it never asked for focus; the toast then
   * went and focus fell to <body>.
   */
  it('Undo in the toast on "You\'re in!" puts focus on the court just freed, never <body>', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
  });

  it('Undo in the toast after Done (on the board) also puts focus on the court just freed', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    await findSlotCell('4:00 PM, Yours, Court 1');
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
  });

  it('"Undo booking" on "You\'re in!" also puts focus on the court just freed', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    await user.click(screen.getByRole('button', { name: /^Undo booking/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
  });

  it('"Done" goes back to the board, where the court now reads "Yours"', async () => {
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    expect(await findSlotCell('4:00 PM, Yours, Court 1')).toHaveAttribute('data-state', 'mine');
    expect(
      await screen.findByText(byWholeText('Badminton: limit reached for today')),
    ).toBeInTheDocument();
  });

  it('hides Undo when self-cancellation is turned off', async () => {
    const me = makeMe();
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, enable_self_cancellation: false },
    });
    const dialog = await openSheet(user);
    expect(within(dialog).getByText(/Cancelling is turned off/)).toBeInTheDocument();
    await user.click(bookButton(dialog));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
});

describe('BookPage — someone booked the court first (S08)', () => {
  it('shows "Sorry, someone just booked that court.", refetches the grid and stays on the page', async () => {
    setSimulateRace(true);
    const slotRequests = vi.fn();
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/slots')) slotRequests();
    });
    const { user } = renderBook();
    const dialog = await openSheet(user);
    const before = slotRequests.mock.calls.length;
    await user.click(bookButton(dialog));

    expect(await screen.findByText('Sorry, someone just booked that court.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Someone booked Court 1 at 4:00 PM a moment ago. The times below are up to date — pick another one.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await findSlotCell(bookedCell('4:00 PM', 'Court 1'))).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(slotRequests.mock.calls.length).toBeGreaterThan(before);
    expect(screen.getByRole('heading', { name: 'Book a court' })).toBeInTheDocument();
  });

  it('closes the open sheet and says so when the 15 s poll shows the court was taken', async () => {
    const { user, queryClient } = renderBook();
    await openSheet(user);
    // Another student books Court 1 at 4 PM while the sheet is open.
    const start = `${mockToday()}T16:00:00+05:30`;
    db.bookings.push({
      id: 'b-race',
      user_id: db.users.find((u) => u.role === 'student' && u.id !== 'u-student-approved')!.id,
      venue_id: 1,
      sport_id: 1,
      booking_date: mockToday(),
      start_time: start,
      end_time: `${mockToday()}T17:00:00+05:30`,
      status: 'CONFIRMED',
      cancellation_reason: null,
      spot_no: 1,
      created_at: `${mockToday()}T14:21:00+05:30`,
    });
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Sorry, someone just booked that court.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: bookedCell('4:00 PM', 'Court 1') }),
    ).toBeInTheDocument();
  });
});

describe('BookPage — other booking errors keep the student on the board', () => {
  async function bookFourPm(code: string, status: number, details?: unknown) {
    server.use(http.post(api('/bookings'), () => apiError(status, code, 'x', details)));
    const view = renderBook();
    const dialog = await openSheet(view.user);
    await view.user.click(bookButton(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Book a court' })).toBeInTheDocument();
    return view;
  }

  it('ALREADY_BOOKED_THIS_SLOT offers My bookings', async () => {
    await bookFourPm('ALREADY_BOOKED_THIS_SLOT', 409);
    expect(screen.getByText('You already booked a court at this time.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See my bookings' })).toHaveAttribute(
      'href',
      '/my-bookings',
    );
  });

  it('QUOTA_EXCEEDED says the day is used up', async () => {
    await bookFourPm('QUOTA_EXCEEDED', 409);
    expect(screen.getByText("You've used all your bookings for today.")).toBeInTheDocument();
  });

  it('SLOT_UNAVAILABLE adds the block reason', async () => {
    await bookFourPm('SLOT_UNAVAILABLE', 409, { block_reason: 'Net repair' });
    expect(screen.getByText('This time is closed now.')).toBeInTheDocument();
    expect(screen.getByText(/“Net repair”/)).toBeInTheDocument();
  });

  it('INVALID_WINDOW says the time can no longer be booked', async () => {
    await bookFourPm('INVALID_WINDOW', 400);
    expect(screen.getByText('That time can no longer be booked.')).toBeInTheDocument();
  });

  it('TERMS_NOT_ACCEPTED keeps the sheet open and asks the student to accept the terms', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    server.use(http.post(api('/bookings'), () => apiError(403, 'TERMS_NOT_ACCEPTED', 'x')));
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    expect(
      await within(dialog).findByText('Please read and accept the terms and conditions first.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: "You're in!" })).not.toBeInTheDocument();
    // /me is fetched again so the route guard can move the student to /terms.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me });
    invalidate.mockRestore();
  });

  it('ACCOUNT_UNVERIFIED refetches /me so the guard can move the student', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    await bookFourPm('ACCOUNT_UNVERIFIED', 403);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me });
    invalidate.mockRestore();
  });
});

describe('BookPage — states', () => {
  it('a failed background refresh of the sports keeps the board, with no error page over it', async () => {
    // The app's queries use networkMode 'always': offline, or a failed refetch on focus, sets
    // isError while the sports are still there. That must not swap the board for an error.
    const { queryClient } = renderBook();
    await findSlotCell(FOUR_PM);
    server.use(http.get(api('/sports'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.sports }));
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.sports)?.status).toBe('error'));
    expect(screen.queryByText("We couldn't load the sports.")).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: FOUR_PM })).toBeInTheDocument();
    expect(sportTile('Badminton')).toBeInTheDocument();
  });

  it('sports that never loaded still say so, with Try again', async () => {
    server.use(http.get(api('/sports'), () => HttpResponse.error()));
    renderBook();
    expect(await screen.findByText("We couldn't load the sports.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('keeps the board and offers Try again when a poll fails', async () => {
    const { user, queryClient } = renderBook();
    await findSlotCell(FOUR_PM);
    server.use(http.get(api('/slots'), () => apiError(500, 'SERVER_ERROR', 'x')));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));

    expect(
      await screen.findByText(/Couldn't refresh — showing times from 2:20 PM/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: FOUR_PM })).not.toHaveAttribute('aria-disabled');
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument());
  });

  /*
   * Review of #354: polling pauses while offline, so no failed poll says "Couldn't refresh" any
   * more. The board says it is offline instead, and refreshes when the network is back.
   */
  it('offline, says so over the last times instead of failing every 15 s; back online it refreshes', async () => {
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/slots')) asked.push(request.url);
    });
    try {
      // The app's own client (networkMode 'always', refetchOnReconnect), not the tests' default
      // (review of #354, student-13: this test could not fail).
      renderBook('/book', makeMe(), createQueryClient());
      await findSlotCell(FOUR_PM);
      act(() => onlineManager.setOnline(false));
      const line = await screen.findByText(
        "You're offline — showing times from 2:20 PM. They update when you're back online.",
      );
      expect(line.closest('[role="status"]')).not.toBeNull();
      expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
      // The last times stay on the board.
      expect(screen.getByRole('button', { name: FOUR_PM })).toBeInTheDocument();

      // Meanwhile someone books Court 1 at 4 PM, and the times on screen grow older than the
      // grid's 5 seconds.
      db.bookings.push({
        id: 'b-while-offline',
        user_id: db.users.find((u) => u.role === 'student' && u.id !== 'u-student-approved')!.id,
        venue_id: 1,
        sport_id: 1,
        booking_date: mockToday(),
        start_time: `${mockToday()}T16:00:00+05:30`,
        end_time: `${mockToday()}T17:00:00+05:30`,
        status: 'CONFIRMED',
        cancellation_reason: null,
        spot_no: 1,
        created_at: `${mockToday()}T14:21:00+05:30`,
      });
      vi.setSystemTime(Date.now() + 6_000);
      const whileOffline = asked.length;

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.queryByText(/You're offline/)).not.toBeInTheDocument());
      // Back online the board asks again at once (no 15 s wait) and shows the court as booked.
      expect(await findSlotCell(bookedCell('4:00 PM', 'Court 1'))).toBeInTheDocument();
      expect(asked.length).toBeGreaterThan(whileOffline);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('offline wins over a failed poll: one line, about being offline', async () => {
    const { queryClient } = renderBook();
    try {
      await findSlotCell(FOUR_PM);
      server.use(http.get(api('/slots'), () => HttpResponse.error()));
      await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
      expect(await screen.findByText(/Couldn't refresh/)).toBeInTheDocument();
      act(() => onlineManager.setOnline(false));
      expect(await screen.findByText(/^You're offline — showing times from/)).toBeInTheDocument();
      expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('offers Try again when the times never load, and shows them once they do', async () => {
    let fail = true;
    server.use(http.get(api('/slots'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
  });

  it('shows "Loading times" while the board is on its way', async () => {
    server.use(
      http.get(api('/slots'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    renderBook();
    expect(await screen.findByText('Loading times')).toHaveAttribute('role', 'status');
    await findBoard();
  });

  it('shows a read-only board and a status banner for a student who is not approved', async () => {
    renderBook('/book', makeMe({ verification_status: 'PENDING' }));
    const slot = await findSlotCell(FOUR_PM);
    expect(slot).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('link', { name: 'See my status' })).toHaveAttribute('href', '/pending');
    // No "Tap an available time" when nothing can be booked.
    expect(screen.queryByText(/an available time to book it/)).not.toBeInTheDocument();
  });

  it('says no courts are open when there are none', async () => {
    server.use(http.get(api('/sports'), () => HttpResponse.json([])));
    renderBook();
    expect(await screen.findByText('No courts are open for booking today.')).toBeInTheDocument();
  });
});

describe('BookPage — Invite friends deep link', () => {
  it('selects the sport, highlights and focuses the slot, and never books by itself', async () => {
    // Old links keep working. A raw "+" in the offset (as pasted from a chat app) still works.
    renderBook(`/book?sport=1&venue=2&start=${mockToday()}T15:00:00+05:30`);

    const linked = await findSlotCell(freeCell('3:00 PM', 'Court 2'));
    await waitFor(() => expect(linked).toHaveFocus());
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
    expect(linked).toHaveAccessibleDescription('The time from your link');
    expect(linked).toHaveAttribute('data-state', 'open');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says so when the linked time is not in the grid', async () => {
    renderBook(`/book?sport=1&venue=4&start=${at('03:00')}`);
    expect(
      await screen.findByText("That time isn't available any more — here are today's times."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('explains why a linked slot cannot be booked (closed by the office)', async () => {
    renderBook(`/book?sport=1&venue=1&start=${at('18:00')}`);
    expect(await screen.findByText('This time is closed now.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The sports office closed Court 1 at 6:00 PM for “Practice”. Pick another time below.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const linked = screen.getByRole('button', { name: '6:00 PM, Closed · Practice, Court 1' });
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
    await waitFor(() => expect(linked).toHaveFocus());
  });

  it('says "Someone booked this court" for a linked time that is taken', async () => {
    renderBook(`/book?sport=1&venue=4&start=${at('17:00')}`);
    expect(await screen.findByText('Someone booked this court')).toBeInTheDocument();
    expect(
      screen.getByText('Court 4 at 5:00 PM is already booked. Pick another time below.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('switches to the linked sport and says when you booked it yourself', async () => {
    renderBook(`/book?sport=2&venue=5&start=${at('17:00')}`);
    expect(await screen.findByText('You booked this court')).toBeInTheDocument();
    expect(screen.getByText('Table 1 at 5:00 PM is yours.')).toBeInTheDocument();
    expect(sportTile('Table tennis')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: 'See my bookings' })).toHaveAttribute(
      'href',
      '/my-bookings',
    );
  });

  it('unfolds earlier times for a game that is over and rings its cell', async () => {
    renderBook(`/book?sport=1&venue=3&start=${at('10:00')}`);
    expect(
      await screen.findByText("That time isn't available any more — here are today's times."),
    ).toBeInTheDocument();
    const over = screen.getByRole('button', { name: '10:00 AM, Over, Court 3' });
    expect(over.closest('[data-highlighted]')).not.toBeNull();
    expect(over).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Hide earlier times' })).toBeInTheDocument();
  });
});

describe('BookPage — hours that ended while closed or booked', () => {
  function closeMorning() {
    // The office closed Court 1 from 9 to 10 AM for a PE class; at 2:20 PM that is over.
    db.blocks.push({
      ...db.blocks[0],
      id: 'blk-morning',
      venue_id: 1,
      recurrence_group_id: null,
      recurrence: null,
      block_date: mockToday(),
      start_time: `${mockToday()}T09:00:00+05:30`,
      end_time: `${mockToday()}T10:00:00+05:30`,
      reason: 'PE class',
    });
  }

  it('folds them with the other earlier hours and leaves them out of the note', async () => {
    closeMorning();
    const { user } = renderBook();
    const board = await findBoard();
    expect(within(board).queryByRole('columnheader', { name: '9:00 AM' })).not.toBeInTheDocument();
    expect(screen.queryByText(/PE class/i)).not.toBeInTheDocument();
    await user.click(within(board).getByRole('button', { name: 'Earlier times (6)' }));
    expect(
      within(board).getByRole('button', { name: '9:00 AM, Closed · PE class, Court 1' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });

  it('an invite link to one unfolds the earlier hours so its ringed cell shows', async () => {
    closeMorning();
    renderBook(`/book?sport=1&venue=1&start=${at('09:00')}`);
    const linked = await findSlotCell('9:00 AM, Closed · PE class, Court 1');
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Hide earlier times' })).toBeInTheDocument();
  });
});

describe('BookPage — desktop (SD01)', () => {
  it('shows the board, "Click", and the right rail with your day and what the times mean', async () => {
    desktop();
    renderBook();

    const board = await findBoard();
    expect(within(board).getByRole('rowheader', { name: 'Court 1' })).toBeInTheDocument();
    expect(within(board).getByRole('button', { name: FOUR_PM })).not.toHaveAttribute(
      'aria-disabled',
    );
    // The same words on every screen: "Click" showed on touch iPads (raters, 22 Dec 2026).
    expect(screen.getByText(/Choose an available time to book it\./)).toBeInTheDocument();

    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    expect(
      await within(rail).findByText(byWholeText('5:00 – 6:00 PM · Table 1')),
    ).toBeInTheDocument();
    expect(within(rail).getByText('Table tennis · Whole court')).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    const key = within(rail).getByRole('region', { name: 'What the times mean' });
    expect(within(key).getAllByRole('listitem')).toHaveLength(6);
    // One key on desktop (the rail's), and the rules live on Profile.
    expect(screen.getAllByRole('region', { name: 'What the times mean' })).toHaveLength(1);
    expect(within(rail).queryByText('Good to know')).not.toBeInTheDocument();
    expect(within(rail).queryByText(/Arrive within/)).not.toBeInTheDocument();
  });

  it('cancelling a new booking from the rail also closes its Undo toast', async () => {
    desktop();
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    const row = (await within(rail).findByText(byWholeText('4:00 – 5:00 PM · Court 1'))).closest(
      'li',
    )!;
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Cancel your 4:00 PM booking?' });
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));
    expect(await screen.findByText('Your 4:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  // Round 5 (student-r4-2 / shared-r4-1): the toast put focus back where it came from (this rail
  // Cancel, which the undo then removes) and undo() then saw no lost focus: it ended on <body>,
  // not on the court just freed. undo() alone owns focus now.
  it("Undo reached from the rail's Cancel: focus goes to the court just freed, not <body> (round 5)", async () => {
    desktop();
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    const row = (await within(rail).findByText(byWholeText('4:00 – 5:00 PM · Court 1'))).closest(
      'li',
    )!;
    within(row).getByRole('button', { name: 'Cancel' }).focus();
    screen.getByRole('button', { name: 'Undo' }).focus(); // Tab from the rail's Cancel
    await user.keyboard('{Enter}');
    expect(document.activeElement).not.toBe(document.body);
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus();
  });

  /* Trying to break the one owner of focus for Undo (round 5). */
  async function bookAndDone(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    return findSlotCell('4:00 PM, Yours, Court 1');
  }

  it('Undo, then focus moved elsewhere while it runs: focus stays there once it is through', async () => {
    const { user } = renderBook();
    await bookAndDone(user);
    server.use(
      http.post(api('/bookings/:id/cancel'), async () => {
        await delay(300);
        return undefined;
      }),
    );
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    // Straight away, while the request runs: on the court, not <body>.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^4:00 PM, Yours, Court 1/ })).toHaveFocus(),
    );
    const tile = sportTile('Squash');
    tile.focus();
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(tile).toHaveFocus();
  });

  it('Undo clicked while focus is elsewhere (Safari: a click moves no focus): focus stays there', async () => {
    const { user } = renderBook();
    await bookAndDone(user);
    const tile = sportTile('Squash');
    tile.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(tile).toHaveFocus();
  });

  it('Undo that fails: the error says so and focus stays on the court (never <body>)', async () => {
    const { user } = renderBook();
    await bookAndDone(user);
    server.use(http.post(api('/bookings/:id/cancel'), () => apiError(500, 'SERVER_ERROR', 'x')));
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Something went wrong on our side/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^4:00 PM, Yours, Court 1/ })).toHaveFocus();
  });
});

/*
 * Review of #354, round 3: a control that removes itself (Undo in a toast, Dismiss on a notice,
 * Try again on a notice or an error) must leave keyboard focus somewhere sensible, never on
 * <body>, and never behind an open sheet; a Try again that fails must say so.
 */
describe('BookPage — controls that go away keep focus on the page (round 3)', () => {
  it('Undo in the toast inside an open confirm sheet keeps focus in the sheet (student-r2-1)', async () => {
    db.settings.default_daily_quota = 3; // so a second court can be booked
    const { user } = renderBook();
    let dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    // Within the toast's 10 s, the student opens another court: the toast moves into its sheet.
    dialog = await openSheet(user, freeCell('8:00 PM', 'Court 1'));
    const undo = await within(dialog).findByRole('button', { name: 'Undo' });
    undo.focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    // Nothing behind the sheet took focus, and the sheet is still for 8 PM.
    expect(screen.getByRole('button', { name: FOUR_PM })).not.toHaveFocus();
    expect(bookButton(dialog)).toHaveAccessibleName(/^Book Court 1, 8–9 PM/);
  });

  it("Undo in the toast inside the rail's cancel sheet keeps focus in that sheet (desktop, student-r2-1)", async () => {
    desktop();
    db.settings.default_daily_quota = 3;
    const { user } = renderBook();
    let dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    dialog = await openSheet(user, freeCell('8:00 PM', 'Court 1'));
    await user.click(bookButton(dialog));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    // The rail's Cancel for 4 PM: the 8 PM booking's toast moves into its sheet.
    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    const fourPm = await waitFor(() => {
      const row = within(rail)
        .getAllByRole('listitem')
        .find((item) => item.textContent?.includes('4:00 – 5:00 PM · Court 1'));
      expect(row).toBeDefined();
      return row!;
    });
    await user.click(within(fourPm).getByRole('button', { name: 'Cancel' }));
    const sheet = await screen.findByRole('alertdialog', { name: /Cancel your 4/ });
    const undo = await within(sheet).findByRole('button', { name: 'Undo' });
    undo.focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    expect(screen.getByRole('alertdialog', { name: /Cancel your 4/ })).toBe(sheet);
  });

  it('Dismiss on the notice above the board puts focus on the page heading', async () => {
    setSimulateRace(true);
    const { user } = renderBook();
    const dialog = await openSheet(user);
    await user.click(bookButton(dialog));
    await screen.findByText('Sorry, someone just booked that court.');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Sorry, someone just booked that court.')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
  });

  it('"Couldn\'t refresh" on the board: Try again that works puts focus on the page heading, not <body>', async () => {
    const { user, queryClient } = renderBook();
    await findSlotCell(FOUR_PM);
    server.use(http.get(api('/slots'), () => apiError(500, 'SERVER_ERROR', 'x')));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    const line = await screen.findByText(/Couldn't refresh — showing times from 2:20 PM/);
    const status = line.closest('[role="status"]')!;
    server.resetHandlers();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
    expect(within(screen.getByRole('table')).getByRole('button', { name: FOUR_PM })).toBeVisible();
    // The live region stays on the page (empty), so the next problem is read out.
    expect(status).toBeInTheDocument();
    expect(status).toHaveTextContent('');
  });

  it('"Couldn\'t refresh" on the board: Try again that fails says so in the same live region', async () => {
    const { user, queryClient } = renderBook();
    await findSlotCell(FOUR_PM);
    server.use(http.get(api('/slots'), () => apiError(500, 'SERVER_ERROR', 'x')));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    const line = await screen.findByText(/Couldn't refresh — showing times from 2:20 PM/);
    const status = line.closest('[role="status"]')!;
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(status).toHaveTextContent(/^Still couldn't refresh/));
    expect(tryAgain).toHaveFocus();
  });

  it('times that never loaded: Try again that works puts focus on the page heading', async () => {
    let fail = true;
    server.use(http.get(api('/slots'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    fail = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus(),
    );
  });

  it('times that never loaded: Try again that fails says so', async () => {
    server.use(http.get(api('/slots'), () => HttpResponse.error()));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText("We still couldn't load the times.")).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
  });

  it('sports that never loaded: Try again that works puts focus on the page heading', async () => {
    let fail = true;
    server.use(http.get(api('/sports'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the sports.")).toBeInTheDocument();
    fail = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus(),
    );
  });

  it('sports that never loaded: Try again that fails says so', async () => {
    server.use(http.get(api('/sports'), () => HttpResponse.error()));
    const { user } = renderBook();
    expect(await screen.findByText("We couldn't load the sports.")).toBeInTheDocument();
    screen.getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText("We still couldn't load the sports.")).toBeInTheDocument();
  });
});

/*
 * Review of #354, round 4 (student-r3-2, student-r3-5): the grid keeps the last sport's or day's
 * board while the next one loads (`keepPreviousData`). After a switch whose times failed, Try
 * again, a poll, the network coming back or a refocus put that old board back in place of the
 * notice while it ran: the focused Try again went with it, and a second failure left focus on
 * <body>. The notice now stays until the times are in, and focus never falls to <body>.
 */
describe('BookPage — times that fail after a switch of sport (round 4)', () => {
  const ttFails = (ms = 150) =>
    http.get(api('/slots'), async ({ request }) => {
      if (new URL(request.url).searchParams.get('sport_id') === '1') return undefined;
      await delay(ms);
      return HttpResponse.error();
    });
  const ttTile = () =>
    within(screen.getByRole('group', { name: 'Sport' })).getByRole('button', {
      name: /Table tennis/,
    });

  async function switchToFailingSport(user: ReturnType<typeof userEvent.setup>) {
    await findSlotCell(FOUR_PM);
    server.use(ttFails());
    await user.click(ttTile());
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    return screen.getByRole('button', { name: 'Try again' });
  }

  it('Try again that fails: the notice stays while it runs (not the last board) and keeps focus', async () => {
    const { user } = renderBook();
    const tryAgain = await switchToFailingSport(user);
    tryAgain.focus();
    await user.keyboard('{Enter}');
    // While it runs: the notice and its (busy) button, not Badminton's board.
    expect(screen.getByText("We couldn't load the times.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: FOUR_PM })).not.toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
    expect(await screen.findByText("We still couldn't load the times.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });

  it('Try again that works: the new sport’s board, focus on the page heading', async () => {
    const { user } = renderBook();
    const tryAgain = await switchToFailingSport(user);
    server.resetHandlers();
    tryAgain.focus();
    await user.keyboard('{Enter}');
    expect(await findBoard('Table tennis')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
  });

  it('a refetch on its own (a poll, the network back, a refocus) keeps the notice while it runs', async () => {
    const { user, queryClient } = renderBook();
    const tryAgain = await switchToFailingSport(user);
    tryAgain.focus();
    const refetch = act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(screen.getByText("We couldn't load the times.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: FOUR_PM })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    await refetch;
    expect(await screen.findByText("We couldn't load the times.")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('a refetch on its own that works while Try again has focus: focus goes to the heading', async () => {
    const { user, queryClient } = renderBook();
    const tryAgain = await switchToFailingSport(user);
    server.resetHandlers();
    tryAgain.focus();
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));
    expect(await findBoard('Table tennis')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
  });

  /*
   * Round 5 (student-r4-1): a failure from before counted as one now. TanStack keeps the error
   * count when it asks again, so a page that opened (or a sport picked again) while the request
   * ran showed "We couldn't load…" before anything had failed. Only a failure this page has shown
   * stays up while it is asked for again.
   */
  it('sports that failed elsewhere (Profile) and load again: the skeleton, not the notice (round 5)', async () => {
    const queryClient = createTestQueryClient();
    await queryClient.prefetchQuery({
      queryKey: queryKeys.sports,
      queryFn: () => Promise.reject(new Error('offline')),
    });
    expect(queryClient.getQueryState(queryKeys.sports)?.status).toBe('error');
    server.use(
      http.get(api('/sports'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    renderBook('/book', makeMe(), queryClient);
    expect(screen.getByText('Loading times')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load the sports.")).not.toBeInTheDocument();
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load the sports.")).not.toBeInTheDocument();
  });

  it('a sport whose times failed earlier, picked again: the last board while they load, not the notice (round 5)', async () => {
    const { user } = renderBook();
    await switchToFailingSport(user);
    await user.click(sportTile('Badminton'));
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
    server.resetHandlers();
    server.use(
      http.get(api('/slots'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    await user.click(ttTile());
    expect(screen.queryByText("We couldn't load the times.")).not.toBeInTheDocument();
    expect(await findBoard('Table tennis')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load the times.")).not.toBeInTheDocument();
  });

  // TanStack cancels the first sport's request as the sport changes, so this passed before too; the
  // rule itself (Try again belongs to the sport it was pressed for) is in
  // lib/useLoadFailure.attacks.test.ts.
  it('Try again on one sport, then another sport picked while it runs: that one loads, with no notice (round 5)', async () => {
    const { user } = renderBook();
    const tryAgain = await switchToFailingSport(user);
    server.resetHandlers();
    server.use(
      http.get(api('/slots'), async ({ request }) => {
        const sportId = new URL(request.url).searchParams.get('sport_id');
        if (sportId === '1') return undefined;
        await delay(400);
        return sportId === '4' ? undefined : HttpResponse.error();
      }),
    );
    tryAgain.focus();
    await user.keyboard('{Enter}');
    await user.click(sportTile('Squash'));
    expect(screen.queryByText("We couldn't load the times.")).not.toBeInTheDocument();
    expect(await findBoard('Squash')).toBeInTheDocument();
    // The first sport's retry ends (it fails): it says nothing about Squash.
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
    expect(screen.queryByText(/couldn't load the times/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Still couldn't/)).not.toBeInTheDocument();
    expect(await findBoard('Squash')).toBeInTheDocument();
  });

  it('sports that never loaded: a refetch on its own keeps the notice, not a skeleton', async () => {
    server.use(
      http.get(api('/sports'), async () => {
        await delay(150);
        return HttpResponse.error();
      }),
    );
    const { queryClient } = renderBook();
    expect(await screen.findByText("We couldn't load the sports.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    const refetch = act(() => queryClient.refetchQueries({ queryKey: queryKeys.sports }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(screen.getByText("We couldn't load the sports.")).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
    await refetch;
    expect(tryAgain).toHaveFocus();
  });
});
