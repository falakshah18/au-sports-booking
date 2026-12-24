import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * History & export, review of #354 round 4 (staff-r3-3, staff-r3-10): after a filter change that
 * failed, Try again swapped the notice for the previous filter's rows while it ran
 * (keepPreviousData), and a second failure said nothing new.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const HISTORY_TABLE = { name: /^Bookings (today|this week|this month|in )/ };
const NOTICE = "We couldn't load the history";

describe('a filter change that fails, then Try again', () => {
  it('the notice stays while it runs (no old rows), then says "Still couldn\'t load."', async () => {
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    await screen.findByRole('table', HISTORY_TABLE);
    server.use(
      http.get(api('/admin/bookings/history'), async ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (format && format !== 'json') return undefined;
        await delay(200);
        return HttpResponse.error();
      }),
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Played');
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    await user.click(retry);
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('table', HISTORY_TABLE)).toBeNull();
    expect(
      await screen.findByText("Still couldn't load.", undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });
});

describe('back to a filter that failed before (round 5, keyed)', () => {
  it('while it loads again, no notice: the rows on screen stay, then its own rows', async () => {
    let failPlayed = true;
    server.use(
      http.get(api('/admin/bookings/history'), async ({ request }) => {
        const url = new URL(request.url);
        const format = url.searchParams.get('format');
        if (format && format !== 'json') return undefined;
        if (url.searchParams.get('outcome') !== 'played') return undefined;
        if (failPlayed) return HttpResponse.error();
        await delay(300);
        return undefined;
      }),
    );
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    await screen.findByRole('table', HISTORY_TABLE);
    const status = screen.getByRole('combobox', { name: 'Status' });
    await user.selectOptions(status, 'Played');
    await screen.findByText(NOTICE, undefined, { timeout: 10_000 });
    await user.selectOptions(status, 'Cancelled');
    await screen.findByRole('table', HISTORY_TABLE);
    failPlayed = false;
    await user.selectOptions(status, 'Played');
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText(NOTICE)).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('table', HISTORY_TABLE)).toHaveAttribute('aria-busy', 'false'),
    );
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe("the history's Try again", () => {
  it('when it works, focus goes to the bookings it loaded, not the top of the page', async () => {
    let fail = true;
    server.use(
      http.get(api('/admin/bookings/history'), ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (!fail || (format && format !== 'json')) return undefined;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    const title = await screen.findByText(NOTICE, undefined, { timeout: 10_000 });
    const retry = within(title.closest('[role="alert"]') as HTMLElement).getByRole('button', {
      name: 'Try again',
    });
    fail = false;
    await user.click(retry);
    const table = await screen.findByRole('table', HISTORY_TABLE);
    // Its first row's student, as "Show more" does for the rows it adds (round 5, staff-r4-3: the
    // table itself kept tabindex=-1, so a click in any cell focused it and Tab went to row 1).
    const firstStudent = within(within(table).getAllByRole('row')[1]).getByRole('button');
    await waitFor(() => expect(firstStudent).toHaveFocus());
    expect(table).not.toHaveAttribute('tabindex');
    const fifth = within(table).getAllByRole('row')[5];
    await user.click(within(fifth).getAllByRole('cell')[1]);
    expect(table).not.toHaveFocus();
  });
});

describe("the charts' Try again (staff-r3-7)", () => {
  it("when it works, focus goes to the charts' heading, not the top of the page", async () => {
    let fail = true;
    server.use(
      http.get(api('/admin/analytics'), () =>
        fail
          ? HttpResponse.json(
              { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
              { status: 500 },
            )
          : undefined,
      ),
    );
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    await screen.findByRole('table', HISTORY_TABLE);
    await screen.findByText("We couldn't load the charts", undefined, { timeout: 10_000 });
    const retry = screen.getAllByRole('button', { name: 'Try again' }).at(-1)!;
    fail = false;
    await user.click(retry);
    const heading = await screen.findByRole('heading', {
      name: /Bookings over the last 12 months/,
    });
    await screen.findByRole('heading', { name: 'Bookings per month' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  });
});
