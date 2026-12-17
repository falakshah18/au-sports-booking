import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkRejectInput } from '@/lib/api/types';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser, toMe } from '@/mocks/rules';
import { api } from '@/mocks/utils';
import { clearCsrfCookie, renderApp } from '@/test/app';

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
  const app = renderApp('/admin/verifications', { persona: 'admin' });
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

  it('a student never reaches ID checks, even by URL', async () => {
    const { lists } = track();
    const { router } = renderApp('/admin/verifications', { persona: 'student_approved' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(screen.queryByText('Riya Shah')).not.toBeInTheDocument();
    expect(lists).toHaveLength(0);
  });

  it('staff whose server permissions lack review_ids see "no access", not the queue', async () => {
    const me = { ...toMe(findUser('u-ravi')!) };
    me.permissions = me.permissions.filter((p) => p !== 'review_ids');
    server.use(http.get(api('/me'), () => HttpResponse.json(me)));
    renderApp('/admin/verifications', { persona: 'admin' });
    expect(await screen.findByText("You don't have access to this page")).toBeVisible();
    expect(screen.queryByText('Riya Shah')).not.toBeInTheDocument();
  });
});

describe('ID checks under attack — reject several at once', () => {
  function trackBulkReject() {
    const bodies: BulkRejectInput[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/admin/users/bulk-reject')) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body as BulkRejectInput));
      }
    });
    return bodies;
  }

  async function openRejectSheet(count: number) {
    const app = await openFirst();
    await app.user.click(screen.getByRole('button', { name: 'Select several' }));
    await app.user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    if (count > 1)
      await app.user.click(screen.getByRole('checkbox', { name: 'Select Meera Vora' }));
    await app.user.click(screen.getByRole('button', { name: `Reject ${count}…` }));
    const sheet = screen.getByRole('alertdialog', {
      name: /^Why are you rejecting \d+ students?\?$/,
    });
    return { ...app, sheet };
  }

  it('cleans HTML-looking and control characters from the message and shows it as text', async () => {
    const bodies = trackBulkReject();
    const { user, sheet } = await openRejectSheet(2);
    await user.click(within(sheet).getByRole('radio', { name: 'Other — write a short message' }));
    fireEvent.change(within(sheet).getByLabelText(/Message for the students/), {
      target: {
        value: '  <b>Retake</b>\u0000 the \u202ephoto\u202c <img src=x onerror=alert(1)>\u0007 ',
      },
    });
    const cleaned = '<b>Retake</b> the photo <img src=x onerror=alert(1)>';
    expect(within(sheet).getByText(`Each student will see: “${cleaned}”`)).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Reject 2 students' }));

    expect(await screen.findByText('Rejected 2 students. Each will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ reason_code: 'OTHER', reason: cleaned });
    expect(findUser('u-riya')!.rejection_reason).toBe(cleaned);
    expect(findUser('u-meera')!.rejection_reason).toBe(cleaned);

    // What Riya was told is shown as text on the Rejected list, never as markup.
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    await user.click(await screen.findByRole('button', { name: /Riya Shah/ }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeVisible();
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === 'SPAN' && !!el.textContent?.startsWith(`Riya was told: “${cleaned}”`),
      ),
    ).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect([...document.querySelectorAll('b')].some((b) => b.textContent === 'Retake')).toBe(false);
  });

  it('a message of only invisible characters is refused in the sheet and never sent', async () => {
    const bodies = trackBulkReject();
    const { user, sheet } = await openRejectSheet(2);
    await user.click(within(sheet).getByRole('radio', { name: 'Other — write a short message' }));
    fireEvent.change(within(sheet).getByLabelText(/Message for the students/), {
      target: { value: '\u200b\u200c\u200d\u2060\u202e\u0001\u0002' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Reject 2 students' }));
    expect(
      within(sheet).getByText('Write a short message for each student (5 to 300 characters).'),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('a double click on "Reject 2 students" sends one request', async () => {
    const bodies = trackBulkReject();
    const { user, sheet } = await openRejectSheet(2);
    await user.dblClick(within(sheet).getByRole('button', { name: 'Reject 2 students' }));
    expect(await screen.findByText('Rejected 2 students. Each will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it('a missing CSRF cookie is explained and rejects nobody', async () => {
    const { user, sheet } = await openRejectSheet(2);
    clearCsrfCookie();
    await user.click(within(sheet).getByRole('button', { name: 'Reject 2 students' }));
    expect(
      await screen.findByText('Your session needs a refresh. Reload the page and try again.'),
    ).toBeVisible();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');
  });
});
