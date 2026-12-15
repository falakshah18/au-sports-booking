import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { VIEW_ONLY_SENTENCE } from '@/auth/roles';
import { getStaffHome } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { StaffHomeSummary } from '@/lib/api/types';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { api } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import StaffHomePage from './StaffHomePage';

/* Mock backend at 2:20 PM: 7 IDs waiting, 3 PM games next, "Practice" block at 6 PM. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

function renderHome(persona: PersonaId, queryClient = createTestQueryClient()) {
  setPersonaId(persona);
  const userId = PERSONAS.find((p) => p.id === persona)!.userId!;
  const me = toMe(findUser(userId)!);
  const user = userEvent.setup();
  const view = renderRoutes([{ path: '/admin', element: <StaffHomePage /> }], {
    initialPath: '/admin',
    session: makeSession(me),
    queryClient,
  });
  return { user, ...view };
}

const link = (name: string | RegExp) => screen.queryByRole('link', { name });

describe('Staff Home — "Needs you now" cards by role', () => {
  it('Super admin: IDs, games starting soon and upcoming blocks, each with one button', async () => {
    renderHome('super_admin');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Good afternoon, Sonia' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '7 students waiting for ID approval' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Oldest has waited 2 days\. Most take under a minute\./),
    ).toBeInTheDocument();
    expect(link('Start checking')).toHaveAttribute('href', '/admin/verifications');
    expect(
      screen.getByRole('heading', { name: /^3:00 PM games start in 40 min$/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Mark anyone who doesn't turn up\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /closed for practice$/ })).toBeInTheDocument();
    expect(link('See blocks')).toHaveAttribute('href', '/admin/blocks');
    expect(screen.getByText('Players on court')).toBeInTheDocument();
    expect(screen.getByText('playing right now')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Next hour' })).toBeInTheDocument();
  });

  it('Reception admin: the same layout, including the blocks card', async () => {
    renderHome('reception_admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(link('Start checking')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open Today' }).length).toBeGreaterThan(0);
    expect(link('See blocks')).toHaveAttribute('href', '/admin/blocks');
    expect(screen.getByRole('heading', { name: /closed for practice$/ })).toBeInTheDocument();
  });

  it('View only: no ID or block cards, no "mark" sentence, and the View only notice', async () => {
    renderHome('view_only');
    expect(await screen.findByText('Good afternoon, Amit')).toBeInTheDocument();
    expect(link('Start checking')).not.toBeInTheDocument();
    expect(link('See blocks')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /games start in/ })).toBeInTheDocument();
    expect(screen.queryByText(/Mark anyone who doesn't turn up/)).not.toBeInTheDocument();
    expect(screen.getByText(VIEW_ONLY_SENTENCE)).toBeInTheDocument();
  });
});

describe('Staff Home — the blocks card follows block_courts, not the response', () => {
  /** What a Super admin's GET /admin/home returns: upcoming_blocks included. */
  async function superAdminSummary() {
    setPersonaId('super_admin');
    const summary = await getStaffHome();
    expect(summary.upcoming_blocks?.items.length).toBeGreaterThan(0);
    return summary;
  }

  it('View only never gets "See blocks", even if upcoming_blocks is in the response', async () => {
    const summaryForSuperAdmin = await superAdminSummary();
    server.use(http.get(api('/admin/home'), () => HttpResponse.json(summaryForSuperAdmin)));
    renderHome('view_only');
    expect(await screen.findByText('Good afternoon, Amit')).toBeInTheDocument();
    expect(link('See blocks')).not.toBeInTheDocument();
  });

  it('a Reception admin whose server permissions lack block_courts (before #174) gets no card', async () => {
    const summaryForSuperAdmin = await superAdminSummary();
    server.use(http.get(api('/admin/home'), () => HttpResponse.json(summaryForSuperAdmin)));
    setPersonaId('reception_admin');
    const me = {
      ...toMe(findUser('u-ravi')!),
      permissions: [
        'manage_bookings',
        'review_ids',
        'view_bookings',
        'view_dashboard',
        'view_history',
      ],
    };
    renderRoutes([{ path: '/admin', element: <StaffHomePage /> }], {
      initialPath: '/admin',
      session: makeSession(me),
      queryClient: createTestQueryClient(),
    });
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(link('Start checking')).toBeInTheDocument();
    expect(link('See blocks')).not.toBeInTheDocument();
  });
});

describe('Staff Home — cards follow the response (null = left out)', () => {
  it('shows the documented empty state when no IDs are waiting', async () => {
    setPersonaId('super_admin');
    const summary = await getStaffHome();
    server.use(
      http.get(api('/admin/home'), () =>
        HttpResponse.json({
          ...summary,
          ids_waiting: { count: 0, oldest_waiting_since: null },
          upcoming_blocks: null,
          starting_soon: null,
        }),
      ),
    );
    renderHome('super_admin');
    expect(
      await screen.findByRole('heading', { name: "No IDs waiting — you're all caught up" }),
    ).toBeInTheDocument();
    expect(link('See blocks')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /games start in/ })).not.toBeInTheDocument();
  });

  it('shows no ID card when ids_waiting is null, whatever the role', async () => {
    setPersonaId('reception_admin');
    const summary = await getStaffHome();
    server.use(
      http.get(api('/admin/home'), () => HttpResponse.json({ ...summary, ids_waiting: null })),
    );
    renderHome('reception_admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(link('Start checking')).not.toBeInTheDocument();
  });
});

/** The example body of `GET /admin/home` in api-design.md, exactly as the real API sends it. */
const API_DESIGN_EXAMPLE: StaffHomeSummary = {
  date: '2026-12-11',
  server_time: '2026-12-11T15:50:00+05:30',
  ids_waiting: { count: 7, oldest_waiting_since: '2026-12-11T10:48:00+05:30' },
  starting_soon: {
    start: '2026-12-11T16:00:00+05:30',
    games: 4,
    players: 12,
    spots_free: 3,
    slots: [
      {
        venue_id: 3,
        venue_name: 'Court 1',
        sport_id: 1,
        sport_name: 'Badminton',
        end: '2026-12-11T17:00:00+05:30',
        capacity: 4,
        booked_count: 3,
        spots_left: 1,
      },
    ],
  },
  upcoming_blocks: {
    count_next_7_days: 2,
    items: [
      {
        block_ids: ['3f1c2b7a-0000-4000-8000-000000000001'],
        recurrence_group_id: null,
        block_date: '2026-12-13',
        start: '2026-12-13T16:00:00+05:30',
        end: '2026-12-13T18:00:00+05:30',
        reason: 'Inter-college practice',
        venue_names: ['Badminton · Court 2'],
        students_notified: 3,
      },
    ],
  },
  today: {
    bookings_today: 64,
    bookings_same_weekday_last_week: 52,
    players_on_court_now: 18,
    courts_in_use_now: 7,
    courts_active: 10,
    no_shows_today: 3,
    cancellations_today: 5,
    spots_offered_today: 216,
    spots_free_today: 40,
    access_ending_soon: 12,
  },
};

describe('Staff Home — the real GET /admin/home body (api-design.md example)', () => {
  it('renders every card and number from the documented shape', async () => {
    server.use(http.get(api('/admin/home'), () => HttpResponse.json(API_DESIGN_EXAMPLE)));
    renderHome('super_admin');
    expect(
      await screen.findByRole('heading', { name: '7 students waiting for ID approval' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Oldest has waited 5 hours\./)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '4:00 PM games start in 10 min' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/12 players on 4 courts\./)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: 'Sunday: Badminton · Court 2 closed for inter-college practice',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(/3 students told by email\./)).toBeInTheDocument();
    expect(screen.getByText(/1 more block coming up\./)).toBeInTheDocument();
    expect(screen.getByText('64')).toBeInTheDocument();
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.getByText('40')).toBeInTheDocument();
  });

  it('A5: the blocks card says how many students were told, in plain words', async () => {
    const withTold = (students_notified: number): StaffHomeSummary => ({
      ...API_DESIGN_EXAMPLE,
      upcoming_blocks: {
        count_next_7_days: 1,
        items: [{ ...API_DESIGN_EXAMPLE.upcoming_blocks!.items[0], students_notified }],
      },
    });
    server.use(http.get(api('/admin/home'), () => HttpResponse.json(withTold(1))));
    const { unmount } = renderHome('reception_admin');
    expect(await screen.findByText(/1 student told by email\./)).toBeInTheDocument();
    expect(screen.queryByText(/more block/)).not.toBeInTheDocument();
    unmount();

    server.use(http.get(api('/admin/home'), () => HttpResponse.json(withTold(0))));
    renderHome('reception_admin');
    expect(await screen.findByText(/No bookings affected\./)).toBeInTheDocument();
    expect(screen.queryByText(/told by email/)).not.toBeInTheDocument();
  });

  it('a very long block reason and court name still render (no crash, full text)', async () => {
    const long = 'Inter-college tournament finals with the visiting teams '.repeat(2).slice(0, 120);
    server.use(
      http.get(api('/admin/home'), () =>
        HttpResponse.json({
          ...API_DESIGN_EXAMPLE,
          upcoming_blocks: {
            count_next_7_days: 1,
            items: [
              {
                ...API_DESIGN_EXAMPLE.upcoming_blocks!.items[0],
                reason: long,
                venue_names: [`Badminton · ${'C'.repeat(100)}`],
              },
            ],
          },
        }),
      ),
    );
    renderHome('super_admin');
    const heading = await screen.findByRole('heading', { name: /closed for inter-college/ });
    expect(heading.textContent).toContain('C'.repeat(100));
    expect(heading).toHaveClass('break-words');
  });
});

describe('Staff Home — "New here?" hint', () => {
  it.each([
    ['super_admin', '/admin/help#check-id'],
    ['reception_admin', '/admin/help#check-id'],
    ['view_only', '/admin/help#whos-playing'],
  ] as const)('%s: links to the guide for the role (#94)', async (persona, href) => {
    renderHome(persona);
    expect(await screen.findByText('New here?')).toBeInTheDocument();
    expect(link('Read the 2-minute guide')).toHaveAttribute('href', href);
  });

  it('can be dismissed once and stays dismissed', async () => {
    const { user, unmount } = renderHome('reception_admin');
    expect(await screen.findByText('New here?')).toBeInTheDocument();
    expect(screen.getByText(/Start with "ID checks" each morning/)).toBeInTheDocument();
    // G17: a no-show can be undone until midnight, not "for a few seconds".
    expect(
      screen.getByText(/A no-show you mark can be undone until midnight\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/for a few seconds/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('New here?')).not.toBeInTheDocument();
    unmount();

    renderHome('reception_admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.queryByText('New here?')).not.toBeInTheDocument();
  });
});

describe('Staff Home — a failed poll (#87: keep data, "Couldn\'t refresh" and Try again)', () => {
  it('keeps the cards and numbers on screen and offers Try again, then recovers', async () => {
    const queryClient = createTestQueryClient();
    const { user } = renderHome('reception_admin', queryClient);
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.getByText('Players on court')).toBeInTheDocument();

    // The 15-second poll fails (API down): the last numbers stay, with a quiet notice.
    server.use(
      http.get(api('/admin/home'), () =>
        HttpResponse.json(
          { error_code: 'SERVER_ERROR', message: 'Something went wrong. Please try again.' },
          { status: 500 },
        ),
      ),
    );
    await queryClient.refetchQueries({ queryKey: queryKeys.admin.home });
    expect(await screen.findByText("Couldn't refresh")).toBeInTheDocument();
    expect(screen.getByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.getByText('Players on court')).toBeInTheDocument();
    expect(link('Start checking')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load today's numbers.")).not.toBeInTheDocument();

    // The API is back: Try again clears the notice.
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText("Couldn't refresh")).not.toBeInTheDocument());
    expect(screen.getByText('Players on court')).toBeInTheDocument();
  });
});
