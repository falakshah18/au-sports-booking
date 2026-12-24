import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailOutboxItem } from '@/lib/api/types';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Email problems, review of #354 round 3: a failed email's "Try again" goes away with its row once
 * the retry is queued, which dropped keyboard focus to <body>; "Try again" on the load error did
 * the same, and a retry there that failed again said nothing.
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

const retryButton = (list: HTMLElement, to: string) =>
  within(list).getByRole('button', {
    name: new RegExp(`^Try again sending the .* email to ${to}$`),
  });

describe('a failed email\'s "Try again" that takes its row away', () => {
  it('moves focus to the next email\'s "Try again"', async () => {
    db.emailOutbox = [
      failedEmail('e-1', 'one@ahduni.edu.in'),
      failedEmail('e-2', 'two@ahduni.edu.in'),
    ];
    const { user, list } = await openList();
    const first = within(list).getAllByRole('button', { name: /^Try again/ })[0];
    const otherTo = first.textContent.includes('one@') ? 'two@ahduni.edu.in' : 'one@ahduni.edu.in';
    await user.click(first);
    await waitFor(() =>
      expect(within(list).getAllByRole('button', { name: /^Try again/ })).toHaveLength(1),
    );
    expect(retryButton(list, otherTo)).toHaveFocus();
  });

  it('the last one: focus moves to the page heading, not <body>', async () => {
    db.emailOutbox = [failedEmail('e-1', 'one@ahduni.edu.in')];
    const { user, list } = await openList();
    await user.click(retryButton(list, 'one@ahduni.edu.in'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement?.closest('main')).not.toBeNull();
  });
});

describe('"Try again" when the email check does not load', () => {
  it('a retry that fails again says so', async () => {
    server.use(http.get(api('/admin/email-outbox/summary'), () => HttpResponse.error()));
    const { user } = renderApp('/admin/audit', { persona: 'super_admin' });
    await screen.findByText("We couldn't check for email problems", undefined, WAIT);
    const banner = screen
      .getByText("We couldn't check for email problems")
      .closest('[role="alert"]') as HTMLElement;
    await user.click(within(banner).getByRole('button', { name: 'Try again' }));
    expect(await within(banner).findByText(/Still couldn't load/)).toBeInTheDocument();
  });
});
