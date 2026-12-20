import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api';
import type { Me } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday, setClockSetting } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setSimulateRace } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import BookPage from './BookPage';
import { byWholeText, findCourtCell, findHourRow } from './hourList.testUtils';

/*
 * Runs against the real mock backend (MSW): persona "Student – approved" (Ananya), mock clock
 * 2:20 PM IST. One booking takes the whole court. Badminton Court 1 today: 2 PM Booked ·
 * 3 PM Booked · 4 PM Free · 5 PM Booked · 6 PM Practice · 7 PM Booked. Badminton has 4 open
 * courts; at 2 PM only Court 4 is free (a walk-in), so 2 PM is the hour open on load.
 * On phones the courts of an hour only exist while that hour is open (AU Native time list), so
 * `slotButton` opens the hour first.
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

const slotButton = (name: string) => findCourtCell(name);
const at = (hhmm: string) => encodeURIComponent(`${mockToday()}T${hhmm}:00+05:30`);

describe('BookPage — slot states (S05)', () => {
  it('shows every state in words, folds earlier hours and writes the quota in plain words', async () => {
    const { user } = renderBook();

    // 2 PM opens on load: the first hour that still has a free court.
    const twoPm = await findHourRow('2:00 PM');
    expect(twoPm).toHaveAttribute('aria-expanded', 'true');
    expect(twoPm).toHaveAccessibleName('2:00 PM, 1 of 4 courts free');
    expect(
      screen.getByRole('button', { name: '2:00 PM, Court 1, Booked, by someone else' }),
    ).toHaveAttribute('aria-disabled', 'true');
    // A walk-in time that has started but is still bookable reads plain "Free".
    expect(
      screen.getByRole('button', { name: '2:00 PM, Court 4, Free, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText("Pick one court. It's yours for the hour.")).toBeInTheDocument();

    expect(await slotButton('3:00 PM, Court 1, Booked, by someone else')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(await slotButton('4:00 PM, Court 1, Free, book the whole court')).not.toHaveAttribute(
      'aria-disabled',
    );
    const practice = await slotButton('6:00 PM, Court 1, Closed · Practice');
    expect(practice).toHaveAttribute('aria-disabled', 'true');
    expect(practice).toHaveTextContent('Court 1 Closed · Practice');

    // The quota line and the venue header.
    expect(screen.getByText(byWholeText('You can book 1 more today'))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Badminton' })).toBeInTheDocument();
    expect(screen.getByText('University Centre, Level 1')).toBeInTheDocument();
    expect(screen.getByText(byWholeText(/^4 courts · \d+ free today$/))).toBeInTheDocument();
    // Today is the selected day in the strip.
    expect(
      within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { pressed: true }),
    ).toHaveAccessibleName(/^Today, \d+ \w+$/);

    // Whole-court bookings: an hour says "N of M free" courts, never spots or players.
    expect(document.body.textContent).not.toMatch(/spots?\b|\d+ left|players?/i);
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label') ?? '').not.toMatch(/spot|left|last/i);
    }

    // Hours that are over: the latest one shows "Over"; earlier ones are folded. Not controls.
    const times = screen.getByRole('list', { name: 'Times' });
    const onePm = within(times).getByText('1:00').closest('li')!;
    expect(onePm).toHaveTextContent('1:00 PM, Over');
    expect(within(onePm).queryByRole('button')).toBeNull();
    expect(times).not.toHaveTextContent('8:00 AM, Over');
    await user.click(screen.getByRole('button', { name: 'Earlier times (5)' }));
    expect(times).toHaveTextContent('8:00 AM, Over');
    expect(screen.getByRole('button', { name: 'Hide earlier times' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    // Table tennis: Ananya already has 5 PM on Table 1, so the rest says "Limit reached".
    await user.click(screen.getByRole('button', { name: 'Table tennis' }));
    const fivePm = await findHourRow('5:00 PM');
    expect(fivePm).toHaveAccessibleName('5:00 PM, Yours · Table 1, 0 of 2 tables free');
    expect(await slotButton('5:00 PM, Table 1, Yours')).not.toHaveAttribute('aria-disabled');
    expect(
      await slotButton("4:00 PM, Table 2, Limit reached, you've used your bookings for today"),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(byWholeText('Limit reached for today'))).toBeInTheDocument();
    // Nothing is free, so no hour opened by itself (4 PM was opened above by the test).
    expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
  });

  it('every court-cell state in the AU Native table reads in words (SPEC §4.5)', async () => {
    const { user } = renderBook();
    // Closed · Practice and Booked (6 PM), Free (7 PM)
    expect(await slotButton('6:00 PM, Court 2, Closed · Practice')).toHaveTextContent(
      'Court 2 Closed · Practice',
    );
    expect(
      screen.getByRole('button', { name: '6:00 PM, Court 4, Booked, by someone else' }),
    ).toHaveTextContent('Court 4 Booked');
    expect(await slotButton('7:00 PM, Court 3, Free, book the whole court')).toHaveTextContent(
      'Court 3 Free',
    );
    // ✓ Selected while the sheet is open
    await user.click(screen.getByRole('button', { name: /^7:00 PM, Court 3, Free/ }));
    await screen.findByRole('dialog', { name: 'Book this court?' });
    const selected = document.querySelector('[data-state="selected"]');
    expect(selected).toHaveTextContent('Court 3 Selected');
    expect(selected).toHaveAttribute('aria-label', '7:00 PM, Court 3, Selected');
    expect(selected?.querySelector('svg')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    // Yours and Limit reached (Table tennis)
    await user.click(screen.getByRole('button', { name: 'Table tennis' }));
    expect(await slotButton('5:00 PM, Table 1, Yours')).toHaveTextContent('Table 1 Yours');
    expect(
      await slotButton("6:00 PM, Table 2, Limit reached, you've used your bookings for today"),
    ).toHaveTextContent('Table 2 Limit reached');
  });
});

describe('BookPage — the time list (phones)', () => {
  it('keeps one hour open, focuses its first free court and leaves past hours out of the tab order', async () => {
    const { user } = renderBook();
    const twoPm = await findHourRow('2:00 PM');
    expect(twoPm).toHaveAttribute('aria-expanded', 'true');
    const twoPmCourts = screen.getByRole('group', { name: '2:00 PM courts' });
    expect(twoPm).toHaveAttribute('aria-controls', twoPmCourts.id);
    expect(within(twoPmCourts).getAllByRole('button')).toHaveLength(4);

    const fourPm = await findHourRow('4:00 PM');
    expect(fourPm).toHaveAttribute('aria-expanded', 'false');
    await user.click(fourPm);
    expect(fourPm).toHaveAttribute('aria-expanded', 'true');
    // One hour open at a time: 2 PM closed and its courts are gone.
    expect(twoPm).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: '2:00 PM courts' })).not.toBeInTheDocument();
    // Focus moved to the first free court of 4 PM.
    expect(
      screen.getByRole('button', { name: '4:00 PM, Court 1, Free, book the whole court' }),
    ).toHaveFocus();

    // Tapping the open hour closes it.
    await user.click(fourPm);
    expect(fourPm).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByRole('button', { expanded: true })).toHaveLength(0);

    // Past hours are text, not controls: tabbing never lands on them.
    const pastRow = screen.getByText('1:00').closest('li')!;
    expect(pastRow.querySelector('button, [tabindex]')).toBeNull();
  });

  it('a "Change" link in the sheet closes it and focuses the control it names', async () => {
    const { user } = renderBook();
    const cell = await slotButton('4:00 PM, Court 1, Free, book the whole court');

    for (const [link, focused] of [
      ['Change time', () => screen.getByRole('button', { name: /^4:00 PM, .* free$/ })],
      ['Change court', () => screen.getByRole('button', { name: /^4:00 PM, Court 1, Free/ })],
      [
        'Change day',
        () =>
          within(screen.getByRole('group', { name: 'Day' })).getByRole('button', {
            pressed: true,
          }),
      ],
      ['Change sport', () => screen.getByRole('button', { name: 'Badminton' })],
    ] as const) {
      await user.click(screen.getByRole('button', { name: /^4:00 PM, Court 1, Free/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
      await user.click(within(dialog).getByRole('button', { name: link }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(focused()).toHaveFocus());
    }
    expect(cell).toBeInTheDocument();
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
    expect(await screen.findByText(byWholeText(/^2 tables · .+ on /))).toBeInTheDocument();
    const strip = screen.getByRole('group', { name: 'Day' });
    expect(within(strip).getByRole('button', { pressed: true })).toHaveAttribute(
      'data-date',
      tomorrow,
    );
    expect(screen.getByRole('button', { name: 'Table tennis' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it.each([
    ['outside the window', () => addDays(mockToday(), 5)],
    ['in the past', () => addDays(mockToday(), -1)],
    ['not a real date', () => '2026-02-30'],
    ['not a date', () => 'tomorrow'],
  ])('ignores a date %s and shows today', async (_why, date) => {
    renderBook(`/book?sport=1&date=${encodeURIComponent(date())}`, withWindow(3));
    expect(await screen.findByText(byWholeText(/^4 courts · \d+ free today$/))).toBeInTheDocument();
    const strip = screen.getByRole('group', { name: 'Day' });
    expect(within(strip).getByRole('button', { pressed: true })).toHaveAttribute(
      'data-date',
      mockToday(),
    );
  });
});

describe('BookPage — phones need no colour key', () => {
  it('writes the state in every court cell instead of a separate key', async () => {
    renderBook();
    await slotButton('4:00 PM, Court 1, Free, book the whole court');
    expect(screen.queryByRole('region', { name: 'Colour key' })).not.toBeInTheDocument();
    for (const cell of document.querySelectorAll('[data-state]')) {
      expect(cell.querySelector('[data-status]')?.textContent).toMatch(
        /^(Free|Selected|Booked|Closed( · .+)?|Yours|Limit reached|Over)$/,
      );
    }
  });
});

describe('BookPage — day strip', () => {
  it('shows 7 days and dims the ones outside the booking window as "not open yet"', async () => {
    renderBook();
    await findHourRow('2:00 PM');
    const strip = screen.getByRole('group', { name: 'Day' });
    const days = within(strip).getAllByRole('button');
    expect(days).toHaveLength(7);
    // advance_booking_days is 0 in the mock: only today is open.
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');
    for (const day of days.slice(1)) {
      expect(day).toHaveAttribute('aria-disabled', 'true');
      expect(day).toHaveAccessibleName(/^\w{3}, \d+ \w+, not open yet$/);
    }
  });

  it('picking another day loads that day and moves the selection', async () => {
    const me = makeMe();
    const tomorrow = addDays(mockToday(), 1);
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/slots')) asked.push(url.searchParams.get('date') ?? 'today');
    });
    // Both the app and the mock backend allow 3 days ahead.
    db.settings.advance_booking_days = 3;
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, advance_booking_days: 3 },
    });
    await findHourRow('2:00 PM');
    const strip = screen.getByRole('group', { name: 'Day' });
    const days = within(strip).getAllByRole('button');
    expect(days.slice(0, 4).every((day) => !day.hasAttribute('aria-disabled'))).toBe(true);
    expect(days[4]).toHaveAttribute('aria-disabled', 'true');

    // A day not open yet does nothing.
    await user.click(days[5]);
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');

    await user.click(days[1]);
    expect(days[1]).toHaveAttribute('aria-pressed', 'true');
    expect(days[0]).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(asked).toContain(tomorrow));
    expect(await screen.findByText(byWholeText(/^4 courts · \d+ free on /))).toBeInTheDocument();
    server.events.removeAllListeners();
  });
});

describe('BookPage — venue header in the evening (SPEC §4.4)', () => {
  afterEach(() => setClockSetting('14:20'));

  it('says "this evening" when only hours from 5 PM on are left today', async () => {
    setClockSetting('18:40');
    resetDb();
    renderBook();
    expect(
      await screen.findByText(byWholeText(/^4 courts · (\d+ free|none free) this evening$/)),
    ).toBeInTheDocument();
  });
});

describe('BookPage — booking (S06, S07)', () => {
  it('confirms with pre-computed times, shows "You\'re in!" and undoes within the grace window', async () => {
    const { user } = renderBook();
    await user.click(await slotButton('4:00 PM, Court 1, Free, book the whole court'));

    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByText('Badminton')).toBeInTheDocument();
    expect(within(dialog).getByText('Court 1')).toBeInTheDocument();
    expect(within(dialog).getByText('Today, Fri 11 Dec')).toBeInTheDocument();
    expect(within(dialog).getByText('4:00 – 5:00 PM')).toBeInTheDocument();
    expect(
      within(dialog).getByText('The whole court, for you and your friends.'),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/already started/)).not.toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/spot|arrive|\d+ of \d+/i);
    // The cancel window is on the My bookings row, not in the sheet.
    expect(within(dialog).queryByText(/Cancel free until/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/This uses your 1 booking today\./)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toHaveFocus();
    // The quota known when booking: 1 a day, so that was the day's booking.
    expect(
      screen.getByText('The whole court is yours. That was your only booking today.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Booked. Undo within 3 min')).toBeInTheDocument();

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
    expect(copied).not.toMatch(/\/book|\?sport=/);
    await user.click(within(invite).getByRole('button', { name: 'Close' }));
    vi.mocked(console.error).mockRestore();

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Booking undone. The court is free again.')).toBeInTheDocument();
    expect(await slotButton('4:00 PM, Court 1, Free, book the whole court')).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('hides Undo when self-cancellation is turned off', async () => {
    const me = makeMe();
    const { user } = renderBook('/book', {
      ...me,
      settings: { ...me.settings, enable_self_cancellation: false },
    });
    await user.click(await slotButton('4:00 PM, Court 1, Free, book the whole court'));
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

    await user.click(await slotButton('4:00 PM, Court 1, Free, book the whole court'));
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
    expect(await slotButton('4:00 PM, Court 1, Booked, by someone else')).toHaveAttribute(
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
    await view.user.click(await slotButton('4:00 PM, Court 1, Free, book the whole court'));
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
    await user.click(await slotButton('4:00 PM, Court 1, Free, book the whole court'));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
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
  it('keeps the grid and offers Try again when a poll fails', async () => {
    const { user, queryClient } = renderBook();
    await slotButton('4:00 PM, Court 1, Free, book the whole court');
    server.use(http.get(api('/slots'), () => apiError(500, 'SERVER_ERROR', 'x')));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.slots.all }));

    expect(
      await screen.findByText(/Couldn't refresh — showing times from 2:20 PM/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '4:00 PM, Court 1, Free, book the whole court' }),
    ).not.toHaveAttribute('aria-disabled');
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument());
  });

  it('shows a read-only grid and a status banner for a student who is not approved', async () => {
    renderBook('/book', makeMe({ verification_status: 'PENDING' }));
    const slot = await slotButton('4:00 PM, Court 1, Free, book the whole court');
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

    // The linked hour (3 PM) opens instead of the first free one.
    const linked = await screen.findByRole('button', {
      name: '3:00 PM, Court 2, Free, book the whole court',
    });
    expect(await findHourRow('3:00 PM')).toHaveAttribute('aria-expanded', 'true');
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
    // The linked hour is open and its court ringed.
    expect(await findHourRow('6:00 PM')).toHaveAttribute('aria-expanded', 'true');
    const linked = screen.getByRole('button', { name: '6:00 PM, Court 1, Closed · Practice' });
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
    // Phones: a past hour is a row that says "Over" (no court cells); it is unfolded and ringed.
    const row = screen.getByText('10:00').closest('li')!;
    expect(row).toHaveAttribute('data-highlighted', 'true');
    expect(row).toHaveTextContent('10:00 AM, Over');
    expect(screen.getByRole('button', { name: 'Hide earlier times' })).toBeInTheDocument();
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
