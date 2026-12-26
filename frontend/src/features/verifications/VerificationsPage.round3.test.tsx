import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { shortcutUndo } from './verificationModel';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * ID checks, review of #354 round 3 (staff-r2-1, staff-r2-4): the decision's own focus request
 * still took focus after the admin had moved it (into the search box during the A wait or a slow
 * approve), so the next letters ran the A and R shortcuts on a student they never looked at.
 * Focus now follows a decision only if it is still in the panel that closed (or on <body>).
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  shortcutUndo.ms = 5000;
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function track() {
  const patches: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'PATCH' && url.pathname.endsWith('/status')) patches.push(url.pathname);
  });
  return patches;
}

function onlyWaiting(...ids: string[]) {
  for (const u of db.users) {
    if (u.verification_status === 'PENDING' && !ids.includes(u.id)) u.onboarding_complete = false;
  }
}

function slowApprovals(ms = 400) {
  server.use(
    http.patch(api('/admin/users/:id/status'), async () => {
      await delay(ms);
      return undefined;
    }),
  );
}

async function openDesktop() {
  viewport(1440);
  const app = renderApp('/admin/verifications', { persona: 'admin' });
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  return { ...app, heading };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const searchBox = () => screen.getByRole('searchbox', { name: 'Search name or email' });

describe('focus moved away during the decision stays where the admin put it', () => {
  it('A, then the search box during the wait: the box keeps focus and its letters never approve', async () => {
    shortcutUndo.ms = 600;
    const patches = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    await screen.findByText('Approving Riya…');

    await user.click(searchBox());
    await user.type(searchBox(), 'n');
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await wait(100);
    expect(searchBox()).toHaveFocus();

    await user.type(searchBox(), 'eha');
    await wait(900);
    expect(screen.queryByText('Approving Meera…')).not.toBeInTheDocument();
    expect(patches).toEqual(['/api/v1/admin/users/u-riya/status']);
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');
    expect(searchBox()).toHaveValue('neha');
  });

  it('a slow "Approve ID", then the search box: focus is not pulled to the next student', async () => {
    slowApprovals();
    const patches = track();
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    await user.click(searchBox());
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await wait(100);
    expect(searchBox()).toHaveFocus();

    await user.keyboard('ka');
    await wait(300);
    expect(screen.queryByText('Approving Meera…')).not.toBeInTheDocument();
    expect(patches).toEqual(['/api/v1/admin/users/u-riya/status']);
  });

  it('the last student, then the search box: focus is not pulled to the page heading', async () => {
    onlyWaiting('u-riya');
    slowApprovals();
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    await user.click(searchBox());
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await wait(150);
    expect(searchBox()).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1, name: 'ID checks' })).not.toHaveFocus();
  });

  it('a request that was not used never fires later (a refetch that brings the panel back)', async () => {
    shortcutUndo.ms = 600;
    const { user, heading, queryClient } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    await screen.findByText('Approving Riya…');
    await user.click(searchBox());
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await wait(100);
    expect(searchBox()).toHaveFocus();
  });
});

describe('focus still follows the decision when it was in the panel', () => {
  it('the A wait with focus on the name: the next student gets focus', async () => {
    shortcutUndo.ms = 80;
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('a slow "Approve ID" with focus left on it: the next student gets focus', async () => {
    slowApprovals();
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('a reject from the sheet: the next student gets focus', async () => {
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = await screen.findByRole('alertdialog');
    await user.click(within(sheet).getByRole('button', { name: /Photo is blurry/ }));
    await user.click(within(sheet).getByRole('button', { name: /^Reject and tell/ }));
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('the last student decided with focus in the panel: the page heading gets focus', async () => {
    onlyWaiting('u-riya');
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'ID checks' })).toHaveFocus(),
    );
  });

  it('on a phone, after "Approve", the next student gets focus', async () => {
    viewport(390);
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });
});
