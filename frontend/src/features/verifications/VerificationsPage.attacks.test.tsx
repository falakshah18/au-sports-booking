import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser, toMe } from '@/mocks/rules';
import { api } from '@/mocks/utils';
import { clearCsrfCookie, renderApp } from '@/test/app';
import { shortcutUndo } from './verificationModel';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/* ID checks (AD03) attacks through the whole app: races with other staff and repeated shortcuts. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => {
  server.close();
  shortcutUndo.ms = 5000;
});
beforeEach(() => {
  // No 5 s Undo wait for A here (VerificationsPage.raters.test.tsx covers it).
  shortcutUndo.ms = 0;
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
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  expect(heading).toBeInTheDocument();
  // The shortcut keys work only while focus is inside the review panel (WCAG 2.1.4).
  act(() => heading.focus());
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
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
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

describe('ID checks under attack — rejecting one student (there is no bulk reject)', () => {
  function trackRejections() {
    const bodies: { status?: string; reason_code?: string; reason?: string }[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH' && request.url.includes('/admin/users/u-riya/status')) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body as (typeof bodies)[number]));
      }
    });
    return bodies;
  }

  async function openRejectSheet() {
    const app = await openFirst();
    await app.user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    return { ...app, sheet };
  }

  it('cleans HTML-looking and control characters from the message and shows it as text', async () => {
    const bodies = trackRejections();
    const { user, sheet } = await openRejectSheet();
    fireEvent.change(within(sheet).getByLabelText(/Message for Riya/), {
      target: {
        value: '  <b>Retake</b>\u0000 the \u202ephoto\u202c <img src=x onerror=alert(1)>\u0007 ',
      },
    });
    const cleaned = '<b>Retake</b> the photo <img src=x onerror=alert(1)>';
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));

    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ reason_code: 'OTHER', reason: cleaned });
    expect(findUser('u-riya')!.rejection_reason).toBe(cleaned);
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');

    // What Riya was told is shown as text on the Rejected list, never as markup.
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    await user.click((await screen.findAllByRole('button', { name: /Riya Shah/ }))[0]);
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
    const bodies = trackRejections();
    const { user, sheet } = await openRejectSheet();
    fireEvent.change(within(sheet).getByLabelText(/Message for Riya/), {
      target: { value: '\u200b\u200c\u200d\u2060\u202e\u0001\u0002' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(
      within(sheet).getByText('Write a short message for Riya (5 to 300 characters).'),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('the message needs 5 visible characters: 4 is refused with the reason, 5 goes through', async () => {
    const bodies = trackRejections();
    const { user, sheet } = await openRejectSheet();
    const field = within(sheet).getByLabelText(/Message for Riya/);
    fireEvent.change(field, { target: { value: '  abcd  ' } });
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(
      within(sheet).getByText('Write a short message for Riya (5 to 300 characters).'),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);

    // Typing again clears the complaint; five characters (right-to-left ones too) are enough.
    fireEvent.change(field, { target: { value: 'مرحبا' } });
    expect(
      within(sheet).queryByText('Write a short message for Riya (5 to 300 characters).'),
    ).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ reason_code: 'OTHER', reason: 'مرحبا' });
  });

  it('the message box stops at 300 characters, also after a quick reason filled it', async () => {
    const { user, sheet } = await openRejectSheet();
    const box = within(sheet).getByLabelText(/Message for Riya/);
    expect(box).toHaveAttribute('maxlength', '300');
    await user.click(
      within(sheet).getByRole('button', { name: 'Not an Ahmedabad University ID card' }),
    );
    // A 300-character paste on top of the ~120-character reason runs past the cap (a paste, not
    // 300 keystrokes, so the test stays inside its time limit on a busy machine).
    await user.click(box);
    await user.paste('x'.repeat(300));
    expect((box as HTMLTextAreaElement).value.length).toBe(300);
    expect(within(sheet).getByText('300 / 300')).toBeInTheDocument();
  });

  it('a quick reason tapped many times, or all of them in turn, sends one request with the last', async () => {
    const bodies = trackRejections();
    const { user, sheet } = await openRejectSheet();
    for (const label of [
      'Photo is blurry or too dark',
      'Not an Ahmedabad University ID card',
      "Name doesn't match",
      'ID card has expired',
      'ID card has expired',
    ]) {
      await user.click(within(sheet).getByRole('button', { name: label }));
    }
    expect(within(sheet).getAllByRole('button', { pressed: true })).toHaveLength(1);
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      reason_code: 'OTHER',
      reason:
        'Your ID card has expired. Please send photos of your current Ahmedabad University ID card.',
    });
  });

  it('Escape closes the reject sheet and rejects nobody', async () => {
    const bodies = trackRejections();
    const { user } = await openRejectSheet();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bodies).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('rejecting a student someone else already decided says so and changes nothing more', async () => {
    const { user, sheet } = await openRejectSheet();
    Object.assign(findUser('u-riya')!, { verification_status: 'APPROVED' });
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(await screen.findByText(/Someone else already checked this student/)).toBeVisible();
    expect(findUser('u-riya')!.verification_status).toBe('APPROVED');
    expect(findUser('u-riya')!.rejection_reason).toBeNull();
  });

  it('a double click on "Reject and tell Riya" sends one request', async () => {
    const bodies = trackRejections();
    const { user, sheet } = await openRejectSheet();
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.dblClick(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeVisible();
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it('a missing CSRF cookie is explained and rejects nobody', async () => {
    const { user, sheet } = await openRejectSheet();
    clearCsrfCookie();
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(
      await screen.findByText('Your session needs a refresh. Reload the page and try again.'),
    ).toBeVisible();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');
  });
});
