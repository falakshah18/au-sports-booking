import { screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * F-10 (cross-browser QA, 25 Dec 2026): the old staff addresses /admin/live, /admin/analytics and
 * /admin/audit-logs said "We can't find that page", although pages.md §3 lists them as moved.
 * They now go to the page that replaced them (a replace, so Back does not bounce through them),
 * behind the same staff check as the page itself.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const titleOf = (page: string) => `${page} · Ahmedabad University Sports Booking`;

const MOVED: Array<[string, string, string]> = [
  ['/admin/live', '/admin/today', 'Today'],
  ['/admin/analytics', '/admin/history', 'History & export'],
  ['/admin/audit-logs', '/admin/audit', 'Activity log'],
];

describe.each(['super_admin', 'admin'] as const)('old staff addresses for a %s', (persona) => {
  it.each(MOVED)('%s goes to %s', async (from, to, title) => {
    const { router } = renderApp(from, { persona });
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
    expect(router.state.historyAction).toBe('REPLACE');
    await waitFor(() => expect(document.title).toBe(titleOf(title)));
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByText("We can't find that page")).not.toBeInTheDocument();
  });
});

describe('old staff addresses: the edges', () => {
  it.each(['/admin/live/', '/ADMIN/LIVE'])('%s goes to Today too', async (from) => {
    const { router } = renderApp(from, { persona: 'super_admin' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/today'));
  });

  it('a signed-out visitor signs in first, and comes back to the old address', async () => {
    const { router } = renderApp('/admin/audit-logs', { persona: 'signed_out' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/admin/audit-logs')}`);
  });

  it('a student is kept out, as from any staff page', async () => {
    const { router } = renderApp('/admin/analytics', { persona: 'student_approved' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
  });

  it('a longer old address is still not found (only the three pages moved)', async () => {
    renderApp('/admin/live/court-1', { persona: 'super_admin' });
    expect(await screen.findByText("We can't find that page")).toBeVisible();
  });
});
