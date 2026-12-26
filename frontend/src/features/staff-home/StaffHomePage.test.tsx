import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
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

/** The number on a "Right now" tile, found by its label. */
function tile(label: string) {
  const item = screen.getByText(label).closest('li')!;
  return within(item);
}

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
    // At 3 PM 11 of the 20 open courts across the ten sports are booked (mocks/db.ts).
    expect(screen.getByText('11 courts booked.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /closed for practice$/ })).toBeInTheDocument();
    expect(link('See blocks')).toHaveAttribute('href', '/admin/blocks');
    expect(screen.getByRole('heading', { name: 'Next hour' })).toBeInTheDocument();
    // No no-show nudge and no player counts any more.
    expect(document.body).not.toHaveTextContent(/turn up|no-show|players?\b|spots?\b/i);
  });

  it('Admin: the same layout, including the ID and blocks cards', async () => {
    renderHome('admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(link('Start checking')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open Today' }).length).toBeGreaterThan(0);
    expect(link('See blocks')).toHaveAttribute('href', '/admin/blocks');
    expect(screen.getByRole('heading', { name: /closed for practice$/ })).toBeInTheDocument();
    expect(screen.queryByText(/view only/i)).not.toBeInTheDocument();
  });
});

describe('Staff Home — "Right now" tiles count courts, not players', () => {
  it('shows Courts in use, Bookings today and Available slots from the summary', async () => {
    setPersonaId('super_admin');
    const summary = await getStaffHome();
    renderHome('super_admin');
    expect(await screen.findByText('Courts in use')).toBeInTheDocument();
    // At 2 PM 12 of the 20 open courts are being played on (mocks/db.ts).
    expect(summary.today.courts_in_use_now).toBe(12);
    expect(
      tile('Courts in use').getByText(String(summary.today.courts_in_use_now)),
    ).toBeInTheDocument();
    expect(tile('Courts in use').getByText('being played on now')).toBeInTheDocument();
    expect(
      tile('Bookings today').getByText(String(summary.today.bookings_today)),
    ).toBeInTheDocument();
    expect(tile('Bookings today').getByText('across all courts')).toBeInTheDocument();
    expect(
      tile('Available slots').getByText(String(summary.today.free_times_today)),
    ).toBeInTheDocument();
    expect(tile('Available slots').getByText('still open to book today')).toBeInTheDocument();
    expect(
      tile('People booked today').getByText(String(summary.today.players_today)),
    ).toBeInTheDocument();
    expect(tile('People booked today').getByText('tentative headcount')).toBeInTheDocument();
    expect(screen.queryByText('Players on court')).not.toBeInTheDocument();
    expect(screen.queryByText('No-shows')).not.toBeInTheDocument();
  });

  it('the Next hour list says Booked for each court, without counts', async () => {
    renderHome('admin');
    const nextHour = (await screen.findByRole('heading', { name: 'Next hour' })).closest(
      'section',
    )!;
    const rows = within(nextHour).getAllByRole('listitem');
    // One row per booked court at 3 PM: 11 in the mock (see "11 courts booked." above).
    expect(rows).toHaveLength(11);
    for (const row of rows) expect(row).toHaveTextContent(/^3:00 PM.+Booked$/);
  });
});

describe('Staff Home in the AU Native look (21 Dec)', () => {
  it('task cards have a plain line icon, no tinted circle, and headings carry no icon', async () => {
    renderHome('super_admin');
    const card = (
      await screen.findByRole('heading', { name: '7 students waiting for ID approval' })
    ).closest('li')!;
    // The icon sits beside the title on its own: no coloured disc behind it.
    expect(card.querySelector('[class*="rounded-full"]')).toBeNull();
    expect(card.querySelector('[class*="-tint"]')).toBeNull();
    const icon = card.querySelector('svg');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveClass('text-au-red');
    // The ID card needs action: an AU Red rule along its top.
    expect(card).toHaveClass('border-t-au-red');
    for (const name of ['Needs you now', 'Right now', 'Next hour']) {
      const heading = screen.getByRole('heading', { level: 2, name });
      expect(heading.querySelector('svg')).toBeNull();
      expect(heading).toHaveClass('font-semibold');
      expect(heading.className).not.toMatch(/uppercase|tracking-/);
    }
  });

  it('the "Right now" numbers are in Playfair, ink', async () => {
    setPersonaId('super_admin');
    const summary = await getStaffHome();
    renderHome('super_admin');
    expect(await screen.findByText('Courts in use')).toBeInTheDocument();
    const number = tile('Courts in use').getByText(String(summary.today.courts_in_use_now));
    expect(number).toHaveClass('font-display', 'text-ink', 'tabular-nums');
  });
});

describe('Staff Home — the blocks card follows block_courts, not the response', () => {
  it('a staff member whose server permissions lack block_courts gets no blocks card', async () => {
    setPersonaId('super_admin');
    const summaryForSuperAdmin = await getStaffHome();
    expect(summaryForSuperAdmin.upcoming_blocks?.items.length).toBeGreaterThan(0);
    server.use(http.get(api('/admin/home'), () => HttpResponse.json(summaryForSuperAdmin)));
    setPersonaId('admin');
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
    setPersonaId('admin');
    const summary = await getStaffHome();
    server.use(
      http.get(api('/admin/home'), () => HttpResponse.json({ ...summary, ids_waiting: null })),
    );
    renderHome('admin');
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
    courts_free: 1,
    slots: [
      {
        venue_id: 3,
        venue_name: 'Court 1',
        sport_id: 1,
        sport_name: 'Badminton',
        end: '2026-12-11T17:00:00+05:30',
        capacity: 1,
        booked_count: 1,
        spots_left: 0,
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
    courts_in_use_now: 7,
    courts_active: 10,
    cancellations_today: 5,
    free_times_today: 40,
    access_ending_soon: 12,
    players_today: 184,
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
    expect(screen.getByText('4 courts booked.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: 'Sunday: Badminton · Court 2 closed for inter-college practice',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(/3 students told by email\./)).toBeInTheDocument();
    expect(screen.getByText(/1 more block coming up\./)).toBeInTheDocument();
    expect(screen.getByText('64')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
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
    const { unmount } = renderHome('admin');
    expect(await screen.findByText(/1 student told by email\./)).toBeInTheDocument();
    expect(screen.queryByText(/more block/)).not.toBeInTheDocument();
    unmount();

    server.use(http.get(api('/admin/home'), () => HttpResponse.json(withTold(0))));
    renderHome('admin');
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

describe('Staff Home — no "New here?" hint (Help page removed)', () => {
  it('never shows the hint or a link to the help page', async () => {
    renderHome('admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.queryByText('New here?')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /help/i })).not.toBeInTheDocument();
  });
});

describe('Staff Home — a failed poll (#87: keep data, "Couldn\'t refresh" and Try again)', () => {
  it('keeps the cards and numbers on screen and offers Try again, then recovers', async () => {
    const queryClient = createTestQueryClient();
    const { user } = renderHome('admin', queryClient);
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.getByText('Courts in use')).toBeInTheDocument();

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
    expect(screen.getByText('Courts in use')).toBeInTheDocument();
    expect(link('Start checking')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load today's numbers.")).not.toBeInTheDocument();

    // The API is back: Try again clears the notice.
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText("Couldn't refresh")).not.toBeInTheDocument());
    expect(screen.getByText('Courts in use')).toBeInTheDocument();
  });
});

/* Raters 22 Dec 2026 (iphone-small IPS-09, tablet T18). */
describe('Staff Home — "Right now" tiles line up', () => {
  it('four tiles: four columns from a portrait tablet, two by two on a phone', async () => {
    renderHome('super_admin');
    await screen.findByText('Courts in use');
    const list = screen.getByText('Courts in use').closest('ul')!;
    // By the room the list has in rem (a size container, QA 25 Dec 2026): 37.5rem is a 640 px
    // screen less its padding, 17rem fits a 320 px phone at normal text; less, one per row.
    expect(list).toHaveClass('@min-[17rem]:grid-cols-2', '@min-[37.5rem]:grid-cols-4');
    expect(screen.getByText('People booked today').closest('li')).toBeInTheDocument();
  });

  it('labels, numbers and subtitles share rows, so a wrapped label never drops one number', async () => {
    renderHome('super_admin');
    await screen.findByText('Courts in use');
    for (const label of [
      'Courts in use',
      'Bookings today',
      'Available slots',
      'People booked today',
    ]) {
      expect(screen.getByText(label).closest('li')).toHaveClass('row-span-3', 'grid-rows-subgrid');
    }
  });
});
