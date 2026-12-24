import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import type { PersonaId } from '@/mocks/personas';
import { server } from '@/mocks/node';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Review of #354, round 4: a load-error notice on every Admin page stays while TanStack loads it
 * again ON ITS OWN (back online, back to the tab, a poll), not only after "Try again": it was
 * swapped for a skeleton, "Try again" went with it and focus fell to the page.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const cases: {
  page: string;
  path: string;
  persona: PersonaId;
  endpoint: string;
  notice: string;
}[] = [
  {
    page: 'Home',
    path: '/admin',
    persona: 'admin',
    endpoint: '/admin/home',
    notice: "We couldn't load today's numbers.",
  },
  {
    page: 'Today',
    path: '/admin/today',
    persona: 'admin',
    endpoint: '/admin/bookings/today',
    notice: "We couldn't load today's games.",
  },
  {
    page: 'ID checks',
    path: '/admin/verifications',
    persona: 'admin',
    endpoint: '/admin/users',
    notice: "We couldn't load the students",
  },
  {
    page: 'Block courts',
    path: '/admin/blocks',
    persona: 'admin',
    endpoint: '/admin/blocks',
    notice: "We couldn't load the blocks",
  },
  {
    page: 'History',
    path: '/admin/history',
    persona: 'admin',
    endpoint: '/admin/bookings/history',
    notice: "We couldn't load the history",
  },
  {
    page: 'History charts',
    path: '/admin/history',
    persona: 'admin',
    endpoint: '/admin/analytics',
    notice: "We couldn't load the charts",
  },
  {
    page: 'Staff & roles',
    path: '/admin/staff',
    persona: 'super_admin',
    endpoint: '/admin/staff',
    notice: "We couldn't load the staff list",
  },
  {
    page: 'Sports & courts',
    path: '/admin/sports',
    persona: 'super_admin',
    endpoint: '/admin/sports',
    notice: "We couldn't load the sports",
  },
  {
    page: 'Activity log',
    path: '/admin/audit',
    persona: 'super_admin',
    endpoint: '/admin/audit-logs',
    notice: "We couldn't load the activity log",
  },
  {
    page: 'Email problems',
    path: '/admin/audit',
    persona: 'super_admin',
    endpoint: '/admin/email-outbox/summary',
    notice: "We couldn't check for email problems",
  },
];

describe.each(cases)('$page: the load fails, then loads again on its own', (c) => {
  it('the notice and its Try again stay (focus too), and stay after a second failure', async () => {
    server.use(
      http.get(api(c.endpoint), async ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (format && format !== 'json') return undefined;
        await delay(150);
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    const { queryClient } = renderApp(c.path, { persona: c.persona });
    const title = await screen.findByText(c.notice, undefined, { timeout: 10_000 });
    const notice = title.closest('[role="alert"]') as HTMLElement;
    const retry = within(notice).getByRole('button', { name: 'Try again' });
    act(() => retry.focus());
    void queryClient.refetchQueries({ type: 'active' });
    await new Promise((r) => setTimeout(r, 60));
    expect(screen.getByText(c.notice)).toBe(title);
    expect(retry).toHaveFocus();
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByText(c.notice)).toBe(title);
    expect(retry).toHaveFocus();
  });

  it('when it loads on its own, focus on Try again moves on: never to the page body', async () => {
    let fail = true;
    server.use(
      http.get(api(c.endpoint), ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (!fail || (format && format !== 'json')) return undefined;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    const { queryClient } = renderApp(c.path, { persona: c.persona });
    const title = await screen.findByText(c.notice, undefined, { timeout: 10_000 });
    const retry = within(title.closest('[role="alert"]') as HTMLElement).getByRole('button', {
      name: 'Try again',
    });
    act(() => retry.focus());
    fail = false;
    await act(() => queryClient.refetchQueries({ type: 'active' }));
    await waitFor(() => expect(screen.queryByText(c.notice)).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).not.toBe(retry);
  });

  it('another page and back while it loads again: loading, not the earlier error (round 5)', async () => {
    let fail = true;
    server.use(
      http.get(api(c.endpoint), async ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (format && format !== 'json') return undefined;
        if (fail) {
          return HttpResponse.json(
            { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
            { status: 500 },
          );
        }
        await delay(400);
        return undefined;
      }),
    );
    const { router } = renderApp(c.path, { persona: c.persona });
    await screen.findByText(c.notice, undefined, { timeout: 10_000 });
    const away = c.path === '/admin' ? '/admin/today' : '/admin';
    await act(() => router.navigate(away));
    await waitFor(() => expect(screen.queryByText(c.notice)).toBeNull());
    fail = false;
    await act(() => router.navigate(c.path));
    for (let n = 0; n < 3; n += 1) {
      await new Promise((r) => setTimeout(r, 100));
      expect(screen.queryByText(c.notice)).toBeNull();
    }
  });
});
