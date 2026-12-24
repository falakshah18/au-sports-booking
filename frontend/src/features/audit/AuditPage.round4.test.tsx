import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Activity log, review of #354 round 4 (staff-r3-10): after a filter change that failed, Try
 * again swapped the notice for the previous filter's rows (keepPreviousData) while it ran, and a
 * second failure came back as a new notice that said nothing new.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const NOTICE = "We couldn't load the activity log";

describe('a filter change that fails, then Try again', () => {
  it('the notice stays while it runs (no old rows), then says "Still couldn\'t load."', async () => {
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0);
    server.use(
      http.get(api('/admin/audit-logs'), async ({ request }) => {
        if (new URL(request.url).searchParams.has('format')) return undefined;
        await delay(200);
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'zzz');
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    await user.click(retry);
    await new Promise((r) => setTimeout(r, 80));
    // While the retry runs: the notice, not the old filter's rows.
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Changes, newest first' })).toBeNull();
    expect(
      await screen.findByText("Still couldn't load.", undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('a filter change that works still shows the old rows while it loads', async () => {
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    await screen.findByRole('list', { name: 'Changes, newest first' });
    server.use(
      http.get(api('/admin/audit-logs'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'Ravi');
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByRole('list', { name: 'Changes, newest first' })).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).toBeNull();
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  });

  it('Try again that works: focus on the list it refreshed ("Changes")', async () => {
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    await screen.findByRole('list', { name: 'Changes, newest first' });
    let fail = true;
    server.use(
      http.get(api('/admin/audit-logs'), () =>
        fail
          ? HttpResponse.json(
              { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
              { status: 500 },
            )
          : undefined,
      ),
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'Ravi');
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    fail = false;
    await user.click(retry);
    await screen.findByRole('list', { name: 'Changes, newest first' });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Changes' })).toHaveFocus());
  });

  it('a page change that fails, then Try again: the notice stays, not page 1', async () => {
    const extra = Array.from({ length: 40 }, (_, i) => ({
      ...db.audit[0],
      id: `extra-${i}`,
      summary: `Change number ${i}`,
    }));
    db.audit = [...db.audit, ...extra];
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    await screen.findByText(/^Showing 1–25 of/);
    server.use(
      http.get(api('/admin/audit-logs'), async ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.has('format') || url.searchParams.get('page') !== '2')
          return undefined;
        await delay(200);
        return HttpResponse.error();
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    await user.click(retry);
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/^Showing 1–25 of/)).toBeNull();
    expect(
      await screen.findByText("Still couldn't load.", undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('back to a search that failed before: no notice while it loads again (round 5, keyed)', async () => {
    let fail = true;
    server.use(
      http.get(api('/admin/audit-logs'), async ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.has('format') || url.searchParams.get('q') !== 'zzz') return undefined;
        if (fail) return HttpResponse.error();
        await delay(300);
        return undefined;
      }),
    );
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    await screen.findByRole('list', { name: 'Changes, newest first' });
    const search = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(search, 'zzz');
    await screen.findByText(NOTICE, undefined, { timeout: 10_000 });
    await user.clear(search);
    await screen.findByRole('list', { name: 'Changes, newest first' });
    fail = false;
    await user.type(search, 'zzz');
    await new Promise((r) => setTimeout(r, 450));
    expect(screen.queryByText(NOTICE)).toBeNull();
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});
