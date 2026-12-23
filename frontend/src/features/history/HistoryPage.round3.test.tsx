import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * History & export, review of #354 round 3: "Show more" and "Show everyone" go away when used and
 * dropped keyboard focus to <body>; a "Show more" that failed again said the same words; a
 * download button was disabled while it had focus.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const HISTORY_TABLE = { name: /^Bookings (today|this week|this month|in )/ };

async function open() {
  const app = renderApp('/admin/history', { persona: 'admin' });
  const table = await screen.findByRole('table', HISTORY_TABLE);
  return { ...app, table };
}

function moreBookings(count: number) {
  const template = db.bookings.find((b) => b.booking_date === '2026-12-11')!;
  for (let i = 0; i < count; i += 1) db.bookings.push({ ...template, id: `bulk-${i}` });
}

describe('"Show more"', () => {
  it('the last page: the button goes, and focus moves to the first row it added', async () => {
    // 30 bookings this week: a page of 25, then the last 5.
    const template = db.bookings.find((b) => b.booking_date === '2026-12-11')!;
    db.bookings = Array.from({ length: 30 }, (_, i) => ({ ...template, id: `only-${i}` }));
    const { user, table } = await open();
    let before = 0;
    // Keyboard only: Enter on "Show more" until the last page is in.
    for (let more = screen.queryByRole('button', { name: 'Show more' }); more;) {
      before = within(table).getAllByRole('row').length - 1;
      more.focus();
      await user.keyboard('{Enter}');
      await waitFor(() =>
        expect(within(table).getAllByRole('row').length - 1).toBeGreaterThan(before),
      );
      more = screen.queryByRole('button', { name: 'Show more' });
    }
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      within(rows[before]).getByRole('button', { name: /show only their bookings/ }),
    ).toHaveFocus();
  });

  it('a page with more after it: focus stays on "Show more"', async () => {
    moreBookings(80);
    const { user } = await open();
    const more = screen.getByRole('button', { name: 'Show more' });
    await user.click(more);
    expect(await screen.findByText(/^Showing 50 of \d+ this week$/)).toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it('a retry that fails again says "Still couldn\'t load more."', async () => {
    moreBookings(40);
    const { user } = await open();
    server.use(
      http.get(api('/admin/bookings/history'), ({ request }) =>
        new URL(request.url).searchParams.get('page') === '2' ? HttpResponse.error() : undefined,
      ),
    );
    const more = screen.getByRole('button', { name: 'Show more' });
    await user.click(more);
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent(/Still/);
    await user.click(more);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("Still couldn't load more."),
    );
    expect(more).toHaveFocus();
  });
});

describe('"Show everyone"', () => {
  it('puts focus in the search box', async () => {
    const { user, table } = await open();
    const name = within(table).getAllByRole('button', { name: /show only their bookings/ })[0];
    await user.click(name);
    await user.click(await screen.findByRole('button', { name: 'Show everyone' }));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveFocus();
  });
});

describe('the download buttons', () => {
  it('the one pressed keeps focus while it works; the other is off', async () => {
    server.use(
      http.get(api('/admin/bookings/history'), async ({ request }) => {
        if (new URL(request.url).searchParams.get('format') !== 'csv') return undefined;
        await delay(300);
        return new HttpResponse('a,b', {
          headers: { 'Content-Disposition': 'attachment; filename="history.csv"' },
        });
      }),
    );
    URL.createObjectURL = vi.fn(() => 'blob:csv');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user } = await open();
    const csv = screen.getByRole('button', { name: 'Download spreadsheet' });
    await user.click(csv);
    await waitFor(() => expect(csv).toHaveAttribute('aria-busy', 'true'));
    expect(csv).not.toBeDisabled();
    expect(csv).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeDisabled();
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeInTheDocument();
    expect(csv).toHaveFocus();
    click.mockRestore();
  });
});
