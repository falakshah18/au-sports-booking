import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api';
import type { Me } from '@/lib/api/types';
import { mockToday } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setSimulateRace } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import BookPage from './BookPage';

/*
 * Runs against the real mock backend (MSW): persona "Student – approved" (Ananya), mock clock
 * 2:20 PM IST. One booking takes the whole court. Badminton Court 1 today: 2 PM Booked ·
 * 3 PM Booked · 4 PM Free · 5 PM Booked · 6 PM Practice · 7 PM Booked.
 */
// Multi-step flows against the mock backend; give them room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 4_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function renderBook(path = '/book', me: Me = makeMe()) {
  const user = userEvent.setup();
  const queryClient = createTestQueryClient();
  const view = renderRoutes(
    [
      { path: '/book', element: <BookPage /> },
      { path: '/my-bookings', element: <p>My bookings page</p> },
    ],
    { initialPath: path, session: makeSession(me), queryClient },
  );
  return { user, queryClient, ...view };
}

const slotButton = (name: string) => screen.findByRole('button', { name });
const at = (hhmm: string) => encodeURIComponent(`${mockToday()}T${hhmm}:00+05:30`);

describe('BookPage — slot states (S05)', () => {
  it('shows every state in words, folds earlier times and writes the quota in plain words', async () => {
    const { user } = renderBook();

    expect(await slotButton('2:00 PM, Booked, Court 1, by someone else')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      screen.getByRole('button', { name: '3:00 PM, Booked, Court 1, by someone else' }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(
      screen.getByRole('button', { name: '4:00 PM, Free, Court 1, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    // A walk-in time that has started but is still bookable reads plain "Free".
    expect(
      screen.getByRole('button', { name: '2:00 PM, Free, Court 4, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    expect(
      screen.getByRole('button', { name: '6:00 PM, Practice, Court 1, court closed' }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('You can book 1 more today')).toBeInTheDocument();
    expect(
      screen.getByText('Tap a free time to book the whole court for your group.'),
    ).toBeInTheDocument();
    // Whole-court bookings: no spot counts or player numbers anywhere on the grid.
    expect(document.body.textContent).not.toMatch(/spots?\b|\d+ left|\d+ of \d+|players?/i);
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label') ?? '').not.toMatch(/spot|left|last/i);
    }
    expect(screen.getByText(/^Today · /)).toBeInTheDocument();

    // Past times are folded per court.
    expect(
      screen.queryByRole('button', { name: '8:00 AM, Over, Court 1' }),
    ).not.toBeInTheDocument();
    const court1 = screen.getByRole('region', { name: 'Court 1' });
    await user.click(within(court1).getByRole('button', { name: 'Show earlier times (6)' }));
    expect(screen.getByRole('button', { name: '8:00 AM, Over, Court 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    // Table tennis: Ananya already has 5 PM on Table 1, so the rest says "Limit reached".
    await user.click(screen.getByRole('button', { name: 'Table tennis' }));
    expect(await slotButton('5:00 PM, You booked, Table 1')).not.toHaveAttribute('aria-disabled');
    expect(
      screen.getByRole('button', {
        name: "4:00 PM, Limit reached, Table 2, you've used your bookings for today",
      }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText("You've used your 1 booking today")).toBeInTheDocument();
  });

  it('shows the colour key under the board on phones', async () => {
    renderBook();
    await slotButton('4:00 PM, Free, Court 1, book the whole court');
    const key = screen.getByRole('region', { name: 'Colour key' });
    expect(
      within(key)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Free — tap to book the whole court',
      'Yours — you booked it',
      'Booked — someone else has it',
      'Closed — by the sports office (reason shown)',
      "Limit reached — you've used today's bookings",
      'Over — the time has passed',
    ]);
    // After the last court on the board.
    const courts = screen.getAllByRole('region', { name: /^Court \d$/ });
    const lastCourt = courts[courts.length - 1];
    expect(lastCourt.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('What the times mean')).not.toBeInTheDocument();
    expect(screen.queryByText('Good to know')).not.toBeInTheDocument();
  });
});

describe('BookPage — booking (S06, S07)', () => {
  it('confirms with pre-computed times, shows "You\'re in!" and undoes within the grace window', async () => {
    const { user } = renderBook();
    await user.click(await slotButton('4:00 PM, Free, Court 1, book the whole court'));

    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByText('Badminton · Court 1')).toBeInTheDocument();
    expect(within(dialog).getByText('Today, 4:00 – 5:00 PM')).toBeInTheDocument();
    expect(
      within(dialog).getByText('The whole court, for you and your friends'),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/already started/)).not.toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/spot|arrive|\d+ of \d+/i);
    expect(
      within(dialog).getByText('Changed your mind? Cancel free until 3:30 PM.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('This uses your 1 booking today.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toHaveFocus();
    expect(screen.getByText('The whole court is yours')).toBeInTheDocument();
    expect(screen.getByText('Booked. Undo within 3 min')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Playing with friends?' })).toBeInTheDocument();

    // Invite friends: a card and a message, no link (no Web Share API in jsdom, so Copy message).
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    expect(
      within(invite).getByRole('figure', { name: /^Invite card: Badminton, Court 1, / }),
    ).toBeInTheDocument();
    await user.click(await within(invite).findByRole('button', { name: 'Copy message' }));
    expect(await screen.findByText('Message copied')).toBeInTheDocument();
    const copied = await navigator.clipboard.readText();
    expect(copied).toBe(
      "Let's play Badminton! I've booked Court 1 for Friday 11 December, 4:00 – 5:00 PM. See you there.",
    );
    expect(copied).not.toMatch(/https?:|\/book|\?sport=/);
    await user.click(within(invite).getByRole('button', { name: 'Close' }));
    vi.mocked(console.error).mockRestore();

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Booking undone. The court is free again.')).toBeInTheDocument();
    expect(await slotButton('4:00 PM, Free, Court 1, book the whole court')).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('hides Undo when self-cancellation is turned off', async () => {
    const me = makeMe();
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, enable_self_cancellation: false },
    });
    await user.click(await slotButton('4:00 PM, Free, Court 1, book the whole court'));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByText(/Cancelling is turned off/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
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

    await user.click(await slotButton('4:00 PM, Free, Court 1, book the whole court'));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    const before = slotRequests.mock.calls.length;
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));

    expect(await screen.findByText('Sorry, someone just booked that court.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Someone booked Court 1 at 4:00 PM a moment ago. The times below are up to date — pick another one.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await slotButton('4:00 PM, Booked, Court 1, by someone else')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(slotRequests.mock.calls.length).toBeGreaterThan(before);
    expect(screen.getByRole('heading', { name: 'Book a court' })).toBeInTheDocument();
    server.events.removeAllListeners();
  });
});

describe('BookPage — other booking errors keep the student on the grid', () => {
  async function bookFourPm(code: string, status: number, details?: unknown) {
    server.use(http.post(api('/bookings'), () => apiError(status, code, 'x', details)));
    const view = renderBook();
    await view.user.click(await slotButton('4:00 PM, Free, Court 1, book the whole court'));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    await view.user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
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
    await user.click(await slotButton('4:00 PM, Free, Court 1, book the whole court'));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
    expect(
      await within(dialog).findByText(
        'Please read and accept the terms and conditions before you book.',
      ),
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
  it('keeps the grid and offers Try again when a poll fails', async () => {
    const { user, queryClient } = renderBook();
    await slotButton('4:00 PM, Free, Court 1, book the whole court');
    server.use(http.get(api('/slots'), () => apiError(500, 'SERVER_ERROR', 'x')));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));

    expect(
      await screen.findByText(/Couldn't refresh — showing times from 2:20 PM/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '4:00 PM, Free, Court 1, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument());
  });

  it('shows a read-only grid and a status banner for a student who is not approved', async () => {
    renderBook('/book', makeMe({ verification_status: 'PENDING' }));
    const slot = await slotButton('4:00 PM, Free, Court 1, book the whole court');
    expect(slot).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('link', { name: 'See my status' })).toHaveAttribute('href', '/pending');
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

    const linked = await screen.findByRole('button', {
      name: '3:00 PM, Free, Court 2, book the whole court',
    });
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
    const linked = screen.getByRole('button', { name: '6:00 PM, Practice, Court 1, court closed' });
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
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
    expect(screen.getByRole('button', { name: 'Table tennis' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('link', { name: 'See my bookings' })).toHaveAttribute(
      'href',
      '/my-bookings',
    );
  });

  it('unfolds earlier times for a game that is over', async () => {
    renderBook(`/book?sport=1&venue=3&start=${at('10:00')}`);
    expect(
      await screen.findByText("That time isn't available any more — here are today's times."),
    ).toBeInTheDocument();
    const linked = screen.getByRole('button', { name: '10:00 AM, Over, Court 3' });
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
  });
});

describe('BookPage — desktop (SD01)', () => {
  it('shows the courts × times board and the right rail', async () => {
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
    const { user } = renderBook();

    const board = await screen.findByRole('table', { name: /Badminton: courts and times/ });
    expect(within(board).getByRole('rowheader', { name: /Court 1/ })).toBeInTheDocument();
    expect(
      within(board).getByRole('button', { name: '2:00 PM, Booked, Court 1, by someone else' }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(
      within(board).getByRole('button', { name: '4:00 PM, Free, Court 1, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    expect(
      screen.getByText('Click a free time to book the whole court for your group.'),
    ).toBeInTheDocument();
    expect(within(board).queryByRole('columnheader', { name: '8:00 AM' })).not.toBeInTheDocument();
    await user.click(within(board).getByRole('button', { name: /Earlier/ }));
    expect(within(board).getByRole('columnheader', { name: '8:00 AM' })).toBeInTheDocument();

    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    expect(await within(rail).findByText('5:00 – 6:00 PM · Table 1')).toBeInTheDocument();
    expect(within(rail).getByText('Table tennis · Whole court')).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    const key = within(rail).getByRole('region', { name: 'Colour key' });
    expect(within(key).getAllByRole('listitem')).toHaveLength(6);
    // Only one colour key on desktop (the rail's), and the rules now live on Profile.
    expect(screen.getAllByRole('region', { name: 'Colour key' })).toHaveLength(1);
    expect(within(rail).queryByText('What the times mean')).not.toBeInTheDocument();
    expect(within(rail).queryByText('Good to know')).not.toBeInTheDocument();
    expect(within(rail).queryByText(/Arrive within/)).not.toBeInTheDocument();
  });
});
