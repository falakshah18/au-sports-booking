import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { VIEW_ONLY_SENTENCE } from '@/auth/roles';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { getTodayBoard } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { TodayBoard } from '@/lib/api/types';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import TodayPage from './TodayPage';

/*
 * Against the mock backend at the mock clock's 2:20 PM: Badminton Court 1 at 2 PM has 3 of 4
 * players (game started 20 min ago, so No-show is allowed), and a seeded no-show at 1 PM.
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

/** A mobile game card (its accessible name also holds the player count). */
const gameCard = (court: string) => screen.getByText(court).closest('button')!;

const rosterPanel = () => screen.getByRole('region', { name: 'Badminton · Court 1' });

describe('Today — desktop board (AD02)', () => {
  it('marks a no-show with an Undo toast, and Undo gives the spot back', async () => {
    setViewport(1440);
    const user = renderToday('reception_admin');

    expect(await screen.findByRole('columnheader', { name: /Now/ })).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: /^Badminton Court 1, 2 PM \(now\): 3\/4, 3 of 4 players booked/,
      }),
    );
    const panel = rosterPanel();
    expect(within(panel).getByText('3 of 4 players booked')).toBeInTheDocument();
    expect(within(panel).getByText(/1 spot free — students can still book/)).toBeInTheDocument();
    expect(within(panel).getByText(/started 20 min ago/)).toBeInTheDocument();

    const noShowButtons = within(panel).getAllByRole('button', { name: /^No-show, / });
    expect(noShowButtons).toHaveLength(3);
    const name = noShowButtons[0].getAttribute('aria-label')!.replace('No-show, ', '');
    await user.click(noShowButtons[0]);

    expect(await screen.findByText(`${name} marked as no-show`)).toBeInTheDocument();
    expect(
      await within(rosterPanel()).findByRole('button', { name: `Undo no-show, ${name}` }),
    ).toBeInTheDocument();
    expect(within(rosterPanel()).getByText('2 of 4 players booked')).toBeInTheDocument();
    const booking = db.bookings.find(
      (b) => findUser(b.user_id)?.full_name === name && b.venue_id === 1 && b.status === 'NO_SHOW',
    );
    expect(booking).toBeDefined();

    // The toast's Undo (not the row's "Undo no-show, …").
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText(`No-show undone. ${name} has their spot back.`),
    ).toBeInTheDocument();
    expect(
      await within(rosterPanel()).findByRole('button', { name: `No-show, ${name}` }),
    ).toBeInTheDocument();
    expect(booking!.status).toBe('CONFIRMED');
  });

  it('undoes a no-show after the game ended, until midnight (G17)', async () => {
    setViewport(1440);
    const user = renderToday('reception_admin');
    await user.click(
      await screen.findByRole('button', {
        name: 'Badminton Court 1, 1 PM: 1/4, 1 of 4 players booked, 1 no-show',
      }),
    );
    const noShow = db.bookings.find(
      (b) =>
        b.venue_id === 1 &&
        b.status === 'NO_SHOW' &&
        b.start_time === istDateTime(mockToday(), '13:00'),
    )!;
    const name = findUser(noShow.user_id)!.full_name!;
    expect(within(rosterPanel()).getByText(/can be undone until midnight/)).toBeInTheDocument();
    await user.click(
      await within(rosterPanel()).findByRole('button', { name: `Undo no-show, ${name}` }),
    );

    expect(
      await screen.findByText(`No-show undone. ${name} has their spot back.`),
    ).toBeInTheDocument();
    expect(noShow.status).toBe('CONFIRMED');
  });

  it('cancels one booking only with a reason (quieter action)', async () => {
    setViewport(1440);
    const user = renderToday('super_admin');
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 4 PM: 1\/4, 1 of 4 players booked/,
      }),
    );
    expect(within(rosterPanel()).getByText(/No-show from 4:10 PM/)).toBeInTheDocument();
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Cancel a booking…' }));

    const sheet = screen.getByRole('alertdialog', { name: 'Cancel a booking' });
    const submit = within(sheet).getByRole('button', { name: /^Cancel .+'s booking$/ });
    await user.click(submit);
    expect(
      within(sheet).getByText('Write the reason the student will see (5 to 500 characters).'),
    ).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText(/Reason the student will see/), {
      target: { value: 'Court needs repair' },
    });
    await user.click(submit);

    expect(
      await screen.findByText(/^Booking cancelled\. .+ will get an email\.$/),
    ).toBeInTheDocument();
    const cancelled = db.bookings.filter(
      (b) => b.status === 'CANCELLED_BY_ADMIN' && b.cancellation_reason === 'Court needs repair',
    );
    expect(cancelled).toHaveLength(1);
  });

  it('needs 5 to 500 characters the student can see, and sends the reason cleaned', async () => {
    setViewport(1440);
    const user = renderToday('reception_admin');
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 4 PM: 1\/4, 1 of 4 players booked/,
      }),
    );
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Cancel a booking…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Cancel a booking' });
    const field = within(sheet).getByLabelText(/Reason the student will see/);
    const submit = within(sheet).getByRole('button', { name: /^Cancel .+'s booking$/ });
    expect(field).toHaveAttribute('maxLength', '500');
    expect(field).toBeRequired();
    const posts: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.url.includes('/override')) posts.push(request.url);
    });

    // 4 characters, and zero-width or blank characters that draw nothing, are refused before
    // sending; the error is tied to the field for screen readers.
    for (const value of [
      'abcd',
      '  ab\u200b\u200bcd  ',
      '\u202e\u202eab',
      '\u2800\u3164\u200b\u200b\u200b',
    ]) {
      fireEvent.change(field, { target: { value } });
      await user.click(submit);
      expect(
        within(sheet).getByText('Write the reason the student will see (5 to 500 characters).'),
      ).toBeInTheDocument();
      expect(field).toHaveAttribute('aria-invalid', 'true');
    }
    // 501 characters (pasted past the field's own limit) are refused too.
    fireEvent.change(field, { target: { value: 'x'.repeat(501) } });
    await user.click(submit);
    expect(posts).toHaveLength(0);

    fireEvent.change(field, { target: { value: '  Court\n\nlights\tbroken \u200b' } });
    await user.click(submit);
    expect(
      await screen.findByText(/^Booking cancelled\. .+ will get an email\.$/),
    ).toBeInTheDocument();
    expect(db.bookings.filter((b) => b.cancellation_reason === 'Court lights broken')).toHaveLength(
      1,
    );
    server.events.removeAllListeners();
  });

  it('a board left over from yesterday offers no No-show and no Undo after midnight', async () => {
    setViewport(1440);
    // The poll after midnight has not landed yet: the old day's board, the server's clock past 00:00.
    setPersonaId('super_admin');
    const real = await getTodayBoard();
    const afterMidnight = `${addDays(mockToday(), 1)}T00:00:05+05:30`;
    server.use(
      http.get(api('/admin/bookings/today'), () =>
        HttpResponse.json({ ...real, server_time: afterMidnight, now_slot_start: null }),
      ),
    );
    const user = renderToday('super_admin');
    // Every game has ended by the server's clock, so the earlier times are folded away.
    await user.click(await screen.findByRole('button', { name: 'Show earlier times' }));
    await user.click(
      screen.getByRole('button', {
        name: 'Badminton Court 1, 1 PM: 1/4, 1 of 4 players booked, 1 no-show',
      }),
    );
    const panel = rosterPanel();
    expect(within(panel).queryByRole('button', { name: /^Undo no-show/ })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^No-show, / })).not.toBeInTheDocument();
    expect(within(panel).queryByText(/^No-show from/)).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole('button', { name: 'Cancel a booking…' }),
    ).not.toBeInTheDocument();
    expect(within(panel).getByText('Booked')).toBeInTheDocument();
    expect(within(panel).getByText('No-show')).toBeInTheDocument();
  });

  it('the free-spots row follows the walk-in cut-off (F18)', async () => {
    setViewport(1440);
    // 40 minutes of the 2 PM game are left; with a 45-minute cut-off students can't book it.
    db.settings.walk_in_cutoff_mins = 45;
    const user = renderToday('reception_admin');
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 2 PM \(now\): 3\/4, 3 of 4 players booked/,
      }),
    );
    expect(
      within(rosterPanel()).getByText('1 spot free — too late to book now'),
    ).toBeInTheDocument();
  });

  it('tells staff to refresh when the student cancelled first (INVALID_OVERRIDE)', async () => {
    setViewport(1440);
    const user = renderToday('super_admin');
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 4 PM: 1\/4, 1 of 4 players booked/,
      }),
    );
    await user.click(within(rosterPanel()).getByRole('button', { name: 'Cancel a booking…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Cancel a booking' });
    fireEvent.change(within(sheet).getByLabelText(/Reason the student will see/), {
      target: { value: 'Court needs repair' },
    });
    // The student's self-cancel wins the race just before staff submit.
    const start = Date.parse(istDateTime(mockToday(), '16:00'));
    for (const b of db.bookings) {
      if (b.venue_id === 1 && Date.parse(b.start_time) === start && b.status === 'CONFIRMED') {
        b.status = 'CANCELLED_BY_USER';
      }
    }
    await user.click(within(sheet).getByRole('button', { name: /^Cancel .+'s booking$/ }));
    expect(
      await within(sheet).findByText(
        'This booking has already changed — the student or another staff member may have just acted. Refresh to see the latest.',
      ),
    ).toBeInTheDocument();
    expect(db.bookings.some((b) => b.cancellation_reason === 'Court needs repair')).toBe(false);
  });
});

describe('Today — no-show: optimistic update, rollback and errors', () => {
  async function openTwoPm(user: ReturnType<typeof renderToday>) {
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 2 PM \(now\): 3\/4, 3 of 4 players booked/,
      }),
    );
    return within(rosterPanel());
  }

  it('updates the roster before the server answers and rolls back when it fails', async () => {
    setViewport(1440);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(api('/admin/bookings/:id/override'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong.' },
          { status: 500 },
        );
      }),
    );
    const queryClient = createTestQueryClient();
    const user = renderToday('reception_admin', queryClient);
    const panel = await openTwoPm(user);
    await user.click(panel.getAllByRole('button', { name: /^No-show, / })[0]);

    expect(await panel.findByText('2 of 4 players booked')).toBeInTheDocument();
    expect(panel.getByText(/2 spots free/)).toBeInTheDocument();
    release();
    expect(await panel.findByText('3 of 4 players booked')).toBeInTheDocument();
    // The refetch after the failure must not put the refused no-show back.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(panel.getByText('3 of 4 players booked')).toBeInTheDocument();
    expect(panel.getAllByRole('button', { name: /^No-show, / })).toHaveLength(3);
  });

  it('a poll that lands while the no-show is on its way keeps it (no flicking back)', async () => {
    setViewport(1440);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // Hold the request, then let the normal mock handler save it.
    server.use(
      http.post(api('/admin/bookings/:id/override'), async () => {
        await gate;
        return undefined;
      }),
    );
    const queryClient = createTestQueryClient();
    const user = renderToday('reception_admin', queryClient);
    const panel = await openTwoPm(user);
    const [noShow] = panel.getAllByRole('button', { name: /^No-show, / });
    const name = noShow.getAttribute('aria-label')!.replace('No-show, ', '');
    await user.click(noShow);
    expect(await panel.findByText('2 of 4 players booked')).toBeInTheDocument();

    // The 10-second poll fires now: the server hasn't saved the no-show yet.
    await queryClient.refetchQueries({ queryKey: queryKeys.admin.today() });
    const cached = queryClient.getQueryData<TodayBoard>(queryKeys.admin.today())!;
    const twoPm = cached.venues
      .find((v) => v.venue_id === 1)!
      .slots.find(
        (slot) => Date.parse(slot.start) === Date.parse(istDateTime(mockToday(), '14:00')),
      )!;
    expect(twoPm).toMatchObject({ booked_count: 2, no_show_count: 1 });
    expect(twoPm.players.find((p) => p.full_name === name)?.status).toBe('NO_SHOW');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(panel.getByText('2 of 4 players booked')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: `Undo no-show, ${name}` })).toBeInTheDocument();

    release();
    expect(await screen.findByText(`${name} marked as no-show`)).toBeInTheDocument();
    expect(within(rosterPanel()).getByText('2 of 4 players booked')).toBeInTheDocument();
  });

  it('says when No-show is allowed if the server says it is too early', async () => {
    setViewport(1440);
    server.use(
      http.post(api('/admin/bookings/:id/override'), () =>
        HttpResponse.json(
          {
            error_code: 'NO_SHOW_TOO_EARLY',
            message: 'A no-show can be marked 10 minutes after the game starts.',
            details: { allowed_from: istDateTime(mockToday(), '14:30') },
          },
          { status: 400 },
        ),
      ),
    );
    const user = renderToday('reception_admin');
    const panel = await openTwoPm(user);
    await user.click(panel.getAllByRole('button', { name: /^No-show, / })[0]);
    expect(await screen.findByText(/You can mark a no-show from 2:30 PM/)).toBeInTheDocument();
  });

  it("gives the server's reason when undo is refused during the day (INVALID_OVERRIDE)", async () => {
    setViewport(1440);
    const user = renderToday('reception_admin');
    const panel = await openTwoPm(user);
    await user.click(panel.getAllByRole('button', { name: /^No-show, / })[0]);
    await screen.findByRole('button', { name: 'Undo' });
    server.use(
      http.post(api('/admin/bookings/:id/override'), () =>
        HttpResponse.json(
          {
            error_code: 'INVALID_OVERRIDE',
            message: "This player can't book any more, so the no-show can't be undone.",
          },
          { status: 400 },
        ),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText("This player can't book any more, so the no-show can't be undone."),
    ).toBeInTheDocument();
    // G17: the game is not "finished" for undo purposes until midnight.
    expect(
      screen.queryByText('This game has finished, so the no-show can no longer be undone.'),
    ).not.toBeInTheDocument();
  });
});

describe('Today — states', () => {
  it('keeps the board and offers Try again when a poll fails', async () => {
    setViewport(1440);
    const user = renderToday('reception_admin');
    await screen.findByRole('columnheader', { name: /Now/ });
    server.use(
      http.get(api('/admin/bookings/today'), () =>
        HttpResponse.json({ error_code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: /^Badminton Court 1, 2 PM/ }));
    // Another refetch (the mutation's invalidation) fails, but the data stays.
    await user.click(screen.getAllByRole('button', { name: /^No-show, / })[0]);
    expect(await screen.findByText("Couldn't refresh")).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Now/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('says so on a day with no bookings', async () => {
    setViewport(1440);
    db.bookings.length = 0;
    renderToday('reception_admin');
    expect(await screen.findByText('No games booked yet today.')).toBeInTheDocument();
  });
});

describe("Today — bookings kept outside today's hours (#190)", () => {
  it('shows the kept 4 PM game after closing moved to 3 PM, in words, and opens its roster', async () => {
    setViewport(1440);
    db.settings.closing_time = '15:00';
    const user = renderToday('reception_admin');

    const cell = await screen.findByRole('button', {
      name: /^Badminton Court 1, 4 PM: 1\/4 Outside hours, 1 of 4 players booked/,
    });
    expect(within(cell).getByText('Outside hours')).toBeInTheDocument();
    await user.click(cell);
    const panel = rosterPanel();
    expect(within(panel).getByText(/^Outside today's hours\./)).toBeInTheDocument();
    expect(within(panel).getByText('1 of 4 players booked')).toBeInTheDocument();
  });

  it('mobile: the kept game card says so too', async () => {
    setViewport(390);
    db.settings.closing_time = '15:00';
    const user = renderToday('reception_admin');
    // Next is the kept 3 PM game (Court 1 is full then): closing moved to 3 PM after booking.
    await user.click(await screen.findByRole('radio', { name: /Next · 3 PM/ }));
    const card = gameCard('Badminton · Court 1');
    expect(within(card).getByText("Outside today's hours")).toBeInTheDocument();
  });
});

describe('Today — View only (AD11, AM12)', () => {
  it('shows the same rosters with read-only tags and no action buttons', async () => {
    setViewport(1440);
    const user = renderToday('view_only');
    await user.click(
      await screen.findByRole('button', {
        name: 'Badminton Court 1, 1 PM: 1/4, 1 of 4 players booked, 1 no-show',
      }),
    );
    const panel = rosterPanel();
    expect(
      within(panel)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual(['Close roster']);
    expect(within(panel).getAllByText('Booked')).toHaveLength(1);
    expect(within(panel).getByText('No-show')).toBeInTheDocument();
    expect(within(panel).getByText(VIEW_ONLY_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancel a booking/ })).not.toBeInTheDocument();
  });

  it('mobile: game cards for "Now" open a bottom-sheet roster without buttons', async () => {
    const user = renderToday('view_only');
    expect(await screen.findByRole('radio', { name: /Now · 2 PM/ })).toBeChecked();
    await user.click(gameCard('Badminton · Court 1'));
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).queryByRole('button', { name: /No-show/ })).not.toBeInTheDocument();
    expect(within(sheet).getAllByText('Booked')).toHaveLength(3);
  });
});

describe('Today — mobile (AM02, AM03)', () => {
  it('lists the next hour and shows the closed court as Closed · practice', async () => {
    const user = renderToday('reception_admin');
    await screen.findByRole('radio', { name: /Now · 2 PM/ });
    await user.click(screen.getByRole('radio', { name: 'Later' }));
    await waitFor(() => expect(screen.getAllByText('Closed · practice')).toHaveLength(2));
    await user.click(screen.getByRole('radio', { name: /Now · 2 PM/ }));
    await user.click(gameCard('Badminton · Court 1'));
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).getAllByRole('button', { name: /^No-show, / })).toHaveLength(3);
  });
});
