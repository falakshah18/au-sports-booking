import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Staff Home, review of #354 round 3: "Try again" on "Couldn't refresh" went away with the notice
 * when it worked, dropping keyboard focus to <body>; when it failed again nothing changed and
 * nothing was said.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe('"Couldn\'t refresh" and its "Try again"', () => {
  it('fails again: says "Still couldn\'t refresh."; works: focus moves to the page heading', async () => {
    const { user, queryClient } = renderApp('/admin', { persona: 'admin' });
    const heading = await screen.findByRole('heading', { level: 1 });
    let fail = true;
    server.use(http.get(api('/admin/home'), () => (fail ? HttpResponse.error() : undefined)));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.home }));
    const notice = (await screen.findByText("Couldn't refresh")).closest(
      '[role="status"],[role="alert"]',
    ) as HTMLElement;
    const retry = within(notice).getByRole('button', { name: 'Try again' });
    await user.click(retry);
    expect(await within(notice).findByText("Still couldn't refresh.")).toBeInTheDocument();
    expect(retry).toHaveFocus();

    fail = false;
    await user.click(retry);
    await waitFor(() => expect(screen.queryByText("Couldn't refresh")).toBeNull());
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('the first load fails, and a slow Try again fails too: the notice stays and says so', async () => {
    server.use(
      http.get(api('/admin/home'), async () => {
        await delay(150);
        return HttpResponse.error();
      }),
    );
    const { user } = renderApp('/admin', { persona: 'admin' });
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    await user.click(retry);
    // While it retries the notice stays (no skeleton), so "Try again" keeps focus.
    expect(screen.getByText("We couldn't load today's numbers.")).toBeInTheDocument();
    expect(
      await screen.findByText("Still couldn't load.", undefined, { timeout: 10_000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });

  it('the first load fails, then Try again works: focus on the page heading', async () => {
    let fail = true;
    server.use(http.get(api('/admin/home'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderApp('/admin', { persona: 'admin' });
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    fail = false;
    await user.click(retry);
    await screen.findByRole('heading', { name: 'Needs you now' });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });
});
