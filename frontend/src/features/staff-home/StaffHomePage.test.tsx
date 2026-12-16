import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { getStaffHome } from '@/lib/api/endpoints';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { api } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import StaffHomePage from './StaffHomePage';

/* Mock backend at 2:20 PM: 7 IDs waiting, 3 PM games next, "Practice" block at 6 PM. */
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

function renderHome(persona: PersonaId) {
  setPersonaId(persona);
  const userId = PERSONAS.find((p) => p.id === persona)!.userId!;
  const me = toMe(findUser(userId)!);
  const user = userEvent.setup();
  const view = renderRoutes([{ path: '/admin', element: <StaffHomePage /> }], {
    initialPath: '/admin',
    session: makeSession(me),
    queryClient: createTestQueryClient(),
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
    // At 3 PM Badminton Courts 1, 3, 4 and Table tennis Table 1 are booked.
    expect(screen.getByText('4 courts booked.')).toBeInTheDocument();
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
  it('shows Courts in use, Bookings today and Free times from the summary', async () => {
    setPersonaId('super_admin');
    const summary = await getStaffHome();
    renderHome('super_admin');
    expect(await screen.findByText('Courts in use')).toBeInTheDocument();
    // At 2 PM every court but Badminton Court 4 is being played on.
    expect(summary.today.players_on_court_now).toBe(6);
    expect(tile('Courts in use').getByText('6')).toBeInTheDocument();
    expect(tile('Courts in use').getByText('being played on now')).toBeInTheDocument();
    expect(
      tile('Bookings today').getByText(String(summary.today.bookings_today)),
    ).toBeInTheDocument();
    expect(tile('Bookings today').getByText('across all courts')).toBeInTheDocument();
    expect(
      tile('Free times').getByText(String(summary.today.spots_free_today)),
    ).toBeInTheDocument();
    expect(tile('Free times').getByText('still free to book today')).toBeInTheDocument();
    expect(screen.queryByText('Players on court')).not.toBeInTheDocument();
    expect(screen.queryByText('No-shows')).not.toBeInTheDocument();
  });

  it('the Next hour list says Booked for each court, without counts', async () => {
    renderHome('admin');
    const nextHour = (await screen.findByRole('heading', { name: 'Next hour' })).closest(
      'section',
    )!;
    const rows = within(nextHour).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toHaveTextContent(/^3:00 PM.+Booked$/);
  });
});

describe('Staff Home — the blocks card follows block_courts, not the response', () => {
  it('a staff member whose server permissions lack block_courts gets no blocks card', async () => {
    setPersonaId('super_admin');
    const summaryForSuperAdmin = await getStaffHome();
    expect(summaryForSuperAdmin.upcoming_blocks?.length).toBeGreaterThan(0);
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

describe('Staff Home — no "New here?" hint (Help page removed)', () => {
  it('never shows the hint or a link to the help page', async () => {
    renderHome('admin');
    expect(await screen.findByText('Good afternoon, Ravi')).toBeInTheDocument();
    expect(screen.queryByText('New here?')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /help/i })).not.toBeInTheDocument();
  });
});
