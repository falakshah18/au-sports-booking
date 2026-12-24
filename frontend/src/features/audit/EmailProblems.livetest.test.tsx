import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { EmailOutboxItem } from '@/lib/api/types';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Email problems, live test of #354 (23 Dec 2026): one guard for every row dropped "Try again" on
 * a second email while the first was retrying; a failed background refresh swapped the list out.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const WAIT = { timeout: 10_000 };

function failedEmail(id: string, to: string): EmailOutboxItem {
  return {
    id,
    to_email: to,
    template: 'VERIFICATION_APPROVED',
    status: 'FAILED',
    attempts: 5,
    last_error_summary: 'The mail server refused the message.',
    created_at: mockNow().toISOString(),
    sent_at: null,
    next_attempt_at: mockNow().toISOString(),
  };
}

async function openList() {
  const view = renderApp('/admin/audit', { persona: 'super_admin' });
  await view.user.click(await screen.findByRole('button', { name: 'See emails' }, WAIT));
  const list = await screen.findByRole('list', { name: "Emails that couldn't be sent" });
  return { ...view, list };
}

describe('Try again is per email (staff-6, staff-14)', () => {
  beforeEach(() => {
    db.emailOutbox = [
      failedEmail('e-1', 'one@ahduni.edu.in'),
      failedEmail('e-2', 'two@ahduni.edu.in'),
      failedEmail('e-3', 'three@ahduni.edu.in'),
    ];
  });

  it('a second and third email are retried while the first is still on its way', async () => {
    const retries: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/retry')) retries.push(request.url);
    });
    server.use(
      http.post(api('/admin/email-outbox/:id/retry'), async () => {
        await delay(300);
        return undefined;
      }),
    );
    const { user, list } = await openList();
    for (const to of ['one', 'two', 'three']) {
      await user.click(within(list).getByRole('button', { name: new RegExp(`Try again.*${to}@`) }));
    }
    await waitFor(() =>
      expect(db.emailOutbox.map((e) => `${e.id}:${e.status}`)).toEqual([
        'e-1:PENDING',
        'e-2:PENDING',
        'e-3:PENDING',
      ]),
    );
    expect(retries).toHaveLength(3);
  });

  it('each row shows its own spinner while its retry is on its way', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/email-outbox/:id/retry'), async () => {
        await gate;
        return undefined;
      }),
    );
    const { user, list } = await openList();
    const one = within(list).getByRole('button', { name: /Try again.*one@/ });
    const two = within(list).getByRole('button', { name: /Try again.*two@/ });
    await user.click(one);
    await user.click(two);
    await waitFor(() => expect(one).toHaveAttribute('aria-busy', 'true'));
    expect(two).toHaveAttribute('aria-busy', 'true');
    const three = within(list).getByRole('button', { name: /Try again.*three@/ });
    expect(three).not.toHaveAttribute('aria-busy', 'true');
    release();
    // Let both retries land before the next test resets the mock database.
    await waitFor(() =>
      expect(db.emailOutbox.map((e) => e.status)).toEqual(['PENDING', 'PENDING', 'FAILED']),
    );
  });

  it('a double tap on one row still sends one retry for it', async () => {
    const retries: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/retry')) retries.push(request.url);
    });
    server.use(
      http.post(api('/admin/email-outbox/:id/retry'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    const { user, list } = await openList();
    await user.dblClick(within(list).getByRole('button', { name: /Try again.*two@/ }));
    await waitFor(() => expect(db.emailOutbox[1].status).toBe('PENDING'));
    expect(retries).toHaveLength(1);
  });
});

describe('a failed background refresh keeps the list (networkMode always)', () => {
  it('the warning and the failed emails stay on screen', async () => {
    db.emailOutbox = [failedEmail('e-1', 'one@ahduni.edu.in')];
    const { list, queryClient } = await openList();
    server.use(
      http.get(api('/admin/email-outbox'), () => HttpResponse.error()),
      http.get(api('/admin/email-outbox/summary'), () => HttpResponse.error()),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.emailOutbox }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("We couldn't check for email problems")).not.toBeInTheDocument();
    expect(list).toBeInTheDocument();
    expect(within(list).getByText('one@ahduni.edu.in')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
