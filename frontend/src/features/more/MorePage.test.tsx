import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const links = () =>
  within(screen.getByRole('navigation', { name: 'More pages' }))
    .getAllByRole('link')
    .map((a) => [a.querySelector('span span')?.textContent, a.getAttribute('href')]);

describe('More (AM10)', () => {
  it('Super admin sees every page with a one-line description', async () => {
    renderApp('/admin/more', { persona: 'super_admin' });
    await screen.findByRole('navigation', { name: 'More pages' });
    expect(links()).toEqual([
      ['History & export', '/admin/history'],
      ['Staff & roles', '/admin/staff'],
      ['Sports & courts', '/admin/sports'],
      ['Booking rules', '/admin/settings'],
      ['Rules & regulations', '/admin/rules'],
      ['Activity log', '/admin/audit'],
    ]);
    expect(screen.getByText('Who changed what, and when')).toBeInTheDocument();
    expect(screen.getByText('Hours, limits, cancel time')).toBeInTheDocument();
    // Removed pages (Dec 14): no Courts & spots, programmes or help (Sports & courts is the
    // smaller Super-admin page of 18 Dec).
    expect(screen.queryByText(/Courts & spots|Programmes|Help & how-to/)).not.toBeInTheDocument();
    expect(screen.getByText('Sonia Mehta')).toBeInTheDocument();
  });

  it('Admin sees everything but Booking rules (hidden, not disabled), and no view-only notice', async () => {
    renderApp('/admin/more', { persona: 'admin' });
    await screen.findByRole('navigation', { name: 'More pages' });
    expect(links()).toEqual([
      ['History & export', '/admin/history'],
      ['Staff & roles', '/admin/staff'],
      ['Activity log', '/admin/audit'],
    ]);
    expect(screen.getByText('Ravi Kumar')).toBeInTheDocument();
    expect(screen.queryByText(/View only/)).not.toBeInTheDocument();
  });

  it('follows a link to the page', async () => {
    const { user, router } = renderApp('/admin/more', { persona: 'admin' });
    const nav = await screen.findByRole('navigation', { name: 'More pages' });
    await user.click(within(nav).getByRole('link', { name: /Activity log/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/audit'));
  });
});
