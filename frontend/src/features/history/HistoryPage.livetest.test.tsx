import { act, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/* History & export, live test of #354 (23 Dec 2026). */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const HISTORY_TABLE = { name: /^Bookings (today|this week|this month|in )/ };

async function open() {
  const app = renderApp('/admin/history', { persona: 'admin' });
  const table = await screen.findByRole('table', HISTORY_TABLE);
  await screen.findByRole('heading', { name: 'Bookings per month' });
  return { ...app, table };
}

describe('column header on a phone held sideways (staff-12)', () => {
  it('sticks to the top of the screen where the app bar scrolls away (500 px tall or less)', async () => {
    const { table } = await open();
    for (const th of within(table).getAllByRole('columnheader')) {
      // Under the sticky app bar on a tall screen; at the top where the app bar is static.
      // (Under its real height since round 2 of the 25 Dec QA: HistoryPage.stickyHeader.test.)
      expect(th.className).toMatch(
        /md:top-\[var\(--staff-appbar-height,calc\(var\(--spacing-appbar\)/,
      );
      expect(th.className).toMatch(
        /max-lg:\[@media\(max-height:500px\)\]:top-\[env\(safe-area-inset-top\)\]/,
      );
    }
  });
});

describe('a failed background refresh keeps the rows and the charts (networkMode always)', () => {
  it('shows no load error over the data already on screen', async () => {
    const { table, queryClient } = await open();
    const rows = within(table).getAllByRole('row').length;
    server.use(
      http.get(api('/admin/bookings/history'), () => HttpResponse.error()),
      http.get(api('/admin/analytics'), () => HttpResponse.error()),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByText("We couldn't load the history")).not.toBeInTheDocument();
    expect(screen.queryByText("We couldn't load the charts")).not.toBeInTheDocument();
    expect(table).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(rows);
    expect(screen.getByRole('heading', { name: 'Bookings per month' })).toBeInTheDocument();
  });

  it('a failed "Show more" keeps the rows already shown and says it failed', async () => {
    const template = db.bookings.find((b) => b.booking_date === '2026-12-11')!;
    for (let i = 0; i < 40; i += 1) db.bookings.push({ ...template, id: `bulk-${i}` });
    const { table, user } = await open();
    expect(screen.getByText(/^Showing 25 of \d+ this week$/)).toBeInTheDocument();
    server.use(
      http.get(api('/admin/bookings/history'), ({ request }) =>
        new URL(request.url).searchParams.get('page') === '2' ? HttpResponse.error() : undefined,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/connection|went wrong|try again/i);
    expect(table).toBeInTheDocument();
    expect(screen.getByText(/^Showing 25 of \d+ this week$/)).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load the history")).not.toBeInTheDocument();
  });

  it('still says so when the first load fails (nothing to keep)', async () => {
    server.use(http.get(api('/admin/bookings/history'), () => HttpResponse.error()));
    renderApp('/admin/history', { persona: 'admin' });
    expect(await screen.findByText("We couldn't load the history")).toBeInTheDocument();
  });
});
