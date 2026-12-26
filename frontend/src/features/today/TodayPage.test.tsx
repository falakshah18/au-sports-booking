import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import { LATCH_MS } from '@/components/ui/Button';
import TodayPage from './TodayPage';

/*
 * Against the mock backend at the mock clock's 2:20 PM. One booking is one whole court:
 * Badminton Court 1 is booked at 1 PM (over), 2 PM (now) and 3 PM, free at 4 PM and closed for
 * "Practice" at 6 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function setViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderToday(persona: PersonaId, queryClient = createTestQueryClient()) {
  setPersonaId(persona);
  const userId = PERSONAS.find((p) => p.id === persona)!.userId!;
  const me = toMe(findUser(userId)!);
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/today', element: <TodayPage /> }], {
    initialPath: '/admin/today',
    session: makeSession(me),
    queryClient,
  });
  return user;
}

const startOf = (hhmm: string) => Date.parse(istDateTime(mockToday(), hhmm));

/** The CONFIRMED booking on Badminton Court 1 at `hhmm` today. */
function court1Booking(hhmm: string) {
  return db.bookings.find(
    (b) =>
      b.venue_id === 1 && Date.parse(b.start_time) === startOf(hhmm) && b.status === 'CONFIRMED',
  );
}

/** Give Court 1's `hhmm` booking to a new student "Aisha Verma" (the only one with that name). */
function bookedByAisha(hhmm: string) {
  for (const u of db.users) if (u.full_name === 'Aisha Verma') u.full_name = 'Seeded Student';
  const booking = court1Booking(hhmm)!;
  db.users.push({
    ...findUser(booking.user_id)!,
    id: 'u-aisha',
    full_name: 'Aisha Verma',
    email: 'aisha.verma@ahduni.edu.in',
  });
  booking.user_id = 'u-aisha';
  booking.player_count = 4;
  return booking;
}

/** A mobile game card (a button holding the court name). */
const gameCard = (court: string) => screen.getByText(court).closest('button')!;

const rosterPanel = () => screen.getByRole('region', { name: 'Badminton · Court 1' });

describe('Today — desktop board (AD02)', () => {
  it('shows who booked each court, free, closed and past cells, without player counts', async () => {
    setViewport(1440);
    bookedByAisha('14:00');
    const user = renderToday('admin');

    expect(await screen.findByRole('columnheader', { name: /Now/ })).toBeInTheDocument();
    const now = screen.getByRole('button', {
      name: 'Badminton Court 1, 2 PM (now): Aisha V., booked by Aisha Verma',
    });
    expect(now).toHaveTextContent(/^Aisha V\.$/);
    expect(screen.getByRole('button', { name: 'Badminton Court 1, 4 PM: Avl' })).toHaveTextContent(
      /^Avl$/,
    );
    const closed = screen.getByRole('button', {
      name: 'Badminton Court 1, 6 PM: Closed, Practice',
    });
    expect(closed).toHaveTextContent(/^Closed$/);

    // Earlier hours are folded away until asked for; a free court that is over says so.
    await user.click(screen.getByRole('button', { name: 'Show earlier times' }));
    expect(
      screen.getByRole('button', { name: 'Badminton Court 4, 8 AM: Not booked' }),
    ).toHaveTextContent(/^Not booked$/);

    // No spot counts or player numbers anywhere on the board.
    expect(document.body).not.toHaveTextContent(/players?\b/i);
    expect(document.body).not.toHaveTextContent(/\d+ of \d+/);
    expect(document.body).not.toHaveTextContent(/spots? (left|free)/i);
    expect(document.body).not.toHaveTextContent(/no-show/i);
  });

  it.each<PersonaId>(['admin', 'super_admin'])(
    'the booking panel names the one booker, with "Cancel this booking…" (%s)',
    async (persona) => {
      setViewport(1440);
      bookedByAisha('14:00');
      const user = renderToday(persona);
      await user.click(
        await screen.findByRole('button', {
          name: /^Badminton Court 1, 2 PM \(now\): .+, booked by/,
        }),
      );
      const panel = rosterPanel();
      expect(within(panel).getByText('Booked by')).toBeInTheDocument();
      expect(within(panel).getByText('Aisha Verma')).toBeInTheDocument();
      expect(within(panel).getByText('aisha.verma@ahduni.edu.in')).toBeInTheDocument();
      expect(within(panel).getByText(/started 20 min ago/)).toBeInTheDocument();
      expect(
        within(panel)
          .getAllByRole('button')
          .map((b) => b.getAttribute('aria-label') ?? b.textContent),
      ).toEqual([
        'Close',
        "Zoom: Front of Aisha Verma's ID card",
        "Zoom: Back of Aisha Verma's ID card",
        'Cancel this booking…',
      ]);
      expect(within(panel).getByText(`Group size: ${4} people (1 + 3)`)).toBeInTheDocument();
      expect(panel).not.toHaveTextContent(/no-show|players?\b|spot/i);
    },
  );

  it('returns focus to the board cell when the desktop panel closes', async () => {
    setViewport(1440);
    const user = renderToday('super_admin');
    const cell = await screen.findByRole('button', { name: 'Badminton Court 1, 4 PM: Avl' });
    await user.click(cell);
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'Badminton · Court 1' })).not.toBeInTheDocument();
    expect(cell).toHaveFocus();
  });

  it('a free court says students can still book it; a past booking has no cancel button', async () => {
    setViewport(1440);
    const user = renderToday('super_admin');
    await user.click(await screen.findByRole('button', { name: 'Badminton Court 1, 4 PM: Avl' }));
    expect(
      within(rosterPanel()).getByText('Available — students can still book this court.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show earlier times' }));
    await user.click(
      screen.getByRole('button', { name: /^Badminton Court 1, 1 PM: .+, booked by/ }),
    );
    const panel = rosterPanel();
    expect(within(panel).getByText('Booked by')).toBeInTheDocument();
    expect(within(panel).getByText(/ended at 2:00 PM/)).toBeInTheDocument();
    expect(
      within(panel).queryByRole('button', { name: 'Cancel this booking…' }),
    ).not.toBeInTheDocument();
  });

  it('cancels the booking only with a reason, and the court shows free again', async () => {
    setViewport(1440);
    const booking = bookedByAisha('15:00');
    const user = renderToday('super_admin');
    await user.click(
      await screen.findByRole('button', {
        name: 'Badminton Court 1, 3 PM: Aisha V., booked by Aisha Verma',
      }),
    );
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Cancel this booking…' }));

    const sheet = screen.getByRole('alertdialog', { name: "Cancel Aisha's booking?" });
    expect(sheet).toHaveTextContent(/Aisha Verma gets an email with your reason/);
    const submit = within(sheet).getByRole('button', { name: "Cancel Aisha's booking" });
    await user.click(submit);
    expect(within(sheet).getByText(/^Write the reason the student will see/)).toBeInTheDocument();
    expect(booking.status).toBe('CONFIRMED');
    fireEvent.change(within(sheet).getByLabelText(/Reason the student will see/), {
      target: { value: 'Court needs repair' },
    });
    // Past Button's double-tap latch (LATCH_MS), as a person fixing the field would be.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(submit);

    expect(
      await screen.findByText('Booking cancelled. Aisha will get an email.'),
    ).toBeInTheDocument();
    expect(booking).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: 'Court needs repair',
    });
    expect(
      await screen.findByRole('button', { name: 'Badminton Court 1, 3 PM: Avl' }),
    ).toBeInTheDocument();
  });

  /** Open the cancel sheet for Aisha's 3 PM booking, then let the student cancel it first. */
  async function loseRaceToStudent(persona: PersonaId) {
    const booking = bookedByAisha('15:00');
    const user = renderToday(persona);
    await user.click(
      await screen.findByRole('button', {
        name: 'Badminton Court 1, 3 PM: Aisha V., booked by Aisha Verma',
      }),
    );
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Cancel this booking…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Cancel Aisha's booking?" });
    fireEvent.change(within(sheet).getByLabelText(/Reason the student will see/), {
      target: { value: 'Court needs repair' },
    });
    // The student's self-cancel wins the race just before staff submit.
    booking.status = 'CANCELLED_BY_USER';
    await user.click(within(sheet).getByRole('button', { name: "Cancel Aisha's booking" }));
    return { booking, sheet };
  }

  it('a cancel that loses the race to the student changes nothing and shows the court free', async () => {
    setViewport(1440);
    const { booking } = await loseRaceToStudent('admin');
    expect(
      await within(rosterPanel()).findByText('Available — students can still book this court.'),
    ).toBeInTheDocument();
    expect(booking.status).toBe('CANCELLED_BY_USER');
    expect(db.bookings.some((b) => b.cancellation_reason === 'Court needs repair')).toBe(false);
  });

  // The refetch after the failed override empties the slot; the cancel sheet must stay open with
  // the INVALID_OVERRIDE explanation (RosterView keeps the player it was opened for).
  it('tells staff to refresh when the student cancelled first (INVALID_OVERRIDE)', async () => {
    setViewport(1440);
    await loseRaceToStudent('admin');
    expect(
      await screen.findByText(
        'This booking has already changed — the student or another staff member may have just acted. Refresh to see the latest.',
      ),
    ).toBeInTheDocument();
  });
});

describe('Today — mobile (AM02, AM03)', () => {
  it('lists the courts for Now with who booked them, and opens the booking in a sheet', async () => {
    bookedByAisha('14:00');
    const user = renderToday('admin');
    expect(await screen.findByRole('radio', { name: /Now · 2 PM/ })).toBeChecked();
    expect(gameCard('Badminton · Court 1')).toHaveTextContent('Booked by Aisha Verma');
    expect(document.body).not.toHaveTextContent(/players?\b|\d+ of \d+|no-show/i);

    await user.click(gameCard('Badminton · Court 1'));
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).getByText('Booked by')).toBeInTheDocument();
    expect(within(sheet).getByText('Aisha Verma')).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Cancel this booking…' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /No-show/i })).not.toBeInTheDocument();
  });

  it('shows available courts as Available and the closed court as Closed · practice', async () => {
    const user = renderToday('super_admin');
    await screen.findByRole('radio', { name: /Now · 2 PM/ });
    await user.click(screen.getByRole('radio', { name: /Next · 3 PM/ }));
    // Court 1 is free at 4 PM, not 3 PM; at 3 PM Badminton Court 2 is free.
    await waitFor(() => expect(gameCard('Badminton · Court 2')).toHaveTextContent('Available'));
    await user.click(screen.getByRole('radio', { name: 'Later' }));
    await waitFor(() => expect(screen.getAllByText('Closed · practice')).toHaveLength(2));
  });
});

describe('Today — states', () => {
  it('says so on a day with no bookings', async () => {
    setViewport(1440);
    db.bookings.length = 0;
    renderToday('admin');
    expect(await screen.findByText('No games booked yet today.')).toBeInTheDocument();
  });
});

/* Raters 22 Dec 2026 (iphone-small IPS-04, android A2, tablet T10). */
describe('Today — offline and portrait tablets', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('offline, it says the games are not updating instead of "updates every 15 seconds"', async () => {
    setViewport(1440);
    renderToday('admin');
    expect(await screen.findByText(/updates every 15 seconds/)).toBeInTheDocument();

    act(() => onlineManager.setOnline(false));

    expect(await screen.findByText("You're offline")).toBeVisible();
    expect(screen.getByText(/Showing the games as of/)).toBeVisible();
    expect(screen.queryByText(/updates every 15 seconds/)).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.queryByText("You're offline")).not.toBeInTheDocument());
  });

  it('offline, the "as of" time uses server_time instead of a skewed device clock (#25)', async () => {
    setViewport(1440);
    server.use(
      http.get('*/admin/bookings/today', () =>
        HttpResponse.json({
          date: '2026-12-26',
          server_time: '2026-12-26T09:15:00+05:30',
          venues: [],
        }),
      ),
    );
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-26T18:45:00+05:30'));
    try {
      renderToday('admin');
      await screen.findByText(/updates every 15 seconds/);
      act(() => onlineManager.setOnline(false));
      expect(await screen.findByText(/Showing the games as of 9:15 AM\./)).toBeVisible();
    } finally {
      spy.mockRestore();
    }
  });

  it('renders the board instead of an infinite skeleton when server_time is missing, falling back safely offline', async () => {
    setViewport(1440);
    server.use(
      http.get('*/admin/bookings/today', () =>
        HttpResponse.json({
          date: '2026-12-26',
          server_time: '',
          venues: [],
        }),
      ),
    );
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-26T18:45:00+05:30'));
    try {
      renderToday('admin');
      expect(await screen.findByText(/updates every 15 seconds/)).toBeInTheDocument();
      act(() => onlineManager.setOnline(false));
      expect(await screen.findByText(/Showing the games as of 6:45 PM\./)).toBeVisible();
    } finally {
      spy.mockRestore();
    }
  });

  it('while the refresh fails, the line says how often it now tries', async () => {
    setViewport(1440);
    const queryClient = createTestQueryClient();
    renderToday('admin', queryClient);
    expect(await screen.findByText(/updates every 15 seconds/)).toBeInTheDocument();

    server.use(http.get('*/admin/bookings/today', () => new HttpResponse(null, { status: 500 })));
    await act(() => queryClient.refetchQueries());

    expect(await screen.findByText(/updates every 60 seconds/)).toBeInTheDocument();
    server.resetHandlers();
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByText(/updates every 15 seconds/)).toBeInTheDocument();
  });

  it('a portrait tablet (768 px) shows the date line and the player search', async () => {
    setViewport(768);
    renderToday('admin');
    const subtitle = await screen.findByText(/updates every 15 seconds/);
    expect(subtitle.closest('header')).not.toHaveClass('sr-only');
    expect(subtitle.closest('header')!.className).toMatch(/max-sm:sr-only/);
    expect(screen.getByRole('searchbox', { name: 'Find a student by name' })).toBeInTheDocument();
  });
});
