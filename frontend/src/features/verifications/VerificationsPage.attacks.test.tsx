import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/* ID checks (AD03) attacks through the whole app: races with other staff and repeated shortcuts. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

function track() {
  const patches: Request[] = [];
  const lists: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'PATCH' && url.pathname.includes('/admin/users/')) patches.push(request);
    if (request.method === 'GET' && url.pathname.endsWith('/admin/users')) lists.push(url.search);
  });
  return { patches, lists };
}

async function openFirst() {
  const app = renderApp('/admin/verifications', { persona: 'reception_admin' });
  expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  // Approving needs no date: the server proposes today + 6 months (ADR-012).
  expect(screen.queryByLabelText(/Access lasts until/)).not.toBeInTheDocument();
  return app;
}

describe('ID checks under attack', () => {
  it('another staff member acted first: says so in plain words and refreshes the list', async () => {
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        HttpResponse.json(
          { error_code: 'INVALID_STATUS_TRANSITION', message: 'transition PENDING->APPROVED' },
          { status: 409 },
        ),
      ),
    );
    const { lists } = track();
    const { user } = await openFirst();
    const before = lists.length;
    await user.keyboard('a');
    expect(await screen.findByText('Someone else already checked this student.')).toBeVisible();
    await waitFor(() => expect(lists.length).toBeGreaterThan(before));
    expect(screen.queryByText(/PENDING->APPROVED/)).not.toBeInTheDocument();
  });

  it('pressing A twice quickly approves that student once (no second PATCH, no other student)', async () => {
    const { patches } = track();
    const { user } = await openFirst();
    await user.keyboard('aa');
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeVisible();
    await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    expect(patches).toHaveLength(1);
    expect(new URL(patches[0].url).pathname).toBe('/api/v1/admin/users/u-riya/status');
  });

  // #92 finding 8: a name stored before the API removed direction controls. U+202E would show
  // the rest of the sentence backwards ("Rejected. Riya will get an email.").
  it('a name with direction-override characters never reverses the toast or the sheet', async () => {
    findUser('u-riya')!.full_name = '\u202eRiya\u2066 Shah\u2069\u202c';
    const { user } = await openFirst();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    expect(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ })).toBeVisible();
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    const toast = await screen.findByText('Rejected. Riya will get an email.');
    expect(toast.textContent).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/u);
  });

  it('a View only user never reaches ID checks, even by URL', async () => {
    renderApp('/admin/verifications', { persona: 'view_only' });
    expect(await screen.findByText("You don't have access to this page")).toBeVisible();
    expect(screen.queryByText('Riya Shah')).not.toBeInTheDocument();
  });
});
