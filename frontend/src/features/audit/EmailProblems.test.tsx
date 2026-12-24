import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailOutboxItem } from '@/lib/api/types';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/* Super admin raters, 22 Dec 2026: Email problems on the Activity log. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const WAIT = { timeout: 10_000 };

function failedEmail(over: Partial<EmailOutboxItem> = {}): EmailOutboxItem {
  return {
    id: 'e-1',
    to_email: 'r-sa-and@ahduni.edu.in',
    template: 'VERIFICATION_APPROVED',
    status: 'FAILED',
    attempts: 5,
    last_error_summary: 'The mail server refused the message.',
    created_at: mockNow().toISOString(),
    sent_at: null,
    next_attempt_at: mockNow().toISOString(),
    ...over,
  };
}

async function openList() {
  const view = renderApp('/admin/audit', { persona: 'super_admin' });
  // The Activity log is a lazy route: give it time to load on a busy machine.
  await view.user.click(await screen.findByRole('button', { name: 'See emails' }, WAIT));
  const list = await screen.findByRole('list', { name: "Emails that couldn't be sent" });
  return { ...view, list };
}

describe('Email problems — raters, 22 Dec 2026', () => {
  it('a triple tap on Try again sends one retry', async () => {
    db.emailOutbox = [failedEmail()];
    const retries: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/retry')) retries.push(request.url);
    });
    const { user, list } = await openList();
    await user.tripleClick(within(list).getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(db.emailOutbox[0].status).toBe('PENDING'));
    expect(retries).toHaveLength(1);
  });

  it('an address moves to its own line whole, and only a too-long one breaks inside', async () => {
    const long = `${'a'.repeat(70)}@ahduni.edu.in`;
    db.emailOutbox = [failedEmail(), failedEmail({ id: 'e-2', to_email: long })];
    const { list } = await openList();
    for (const address of ['r-sa-and@ahduni.edu.in', long]) {
      const shown = within(list).getByText(address);
      expect(shown).toHaveClass('inline-block', 'max-w-full', 'wrap-anywhere');
    }
  });

  it('on a phone the button sits under the text instead of squeezing it', async () => {
    db.emailOutbox = [failedEmail()];
    const { list } = await openList();
    const text = within(list).getByText('r-sa-and@ahduni.edu.in').closest('div')!;
    expect(text).toHaveClass('basis-full', 'sm:basis-0');
  });
});
