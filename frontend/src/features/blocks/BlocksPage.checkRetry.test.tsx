import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { clearViewport, PHONE, setViewport } from '@/test/a11y';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

/*
 * F-02 (cross-browser QA, 25 Dec 2026): one failed clash check (`POST /admin/blocks/preview` 500)
 * left "Something went wrong on our side. Please try again." on screen with nothing to try again,
 * and "Block court" off, even after the server came back and the reason was edited (the reason is
 * not part of the check). Only a new court or time recovered. Now the clash summary has a Try
 * again, and an edit made while the check has failed asks again. Same for Edit block.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

const OUR_SIDE = 'Something went wrong on our side. Please try again.';

function renderPage() {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderWithProviders(<BlocksPage />, { session: makeSession(me) });
}

/** Counts the requests to `path` (method and exact path after /api/v1). */
function count(method: string, path: string | RegExp) {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const pathname = new URL(request.url).pathname.replace(/^\/api\/v1/, '');
    const match = typeof path === 'string' ? pathname === path : path.test(pathname);
    if (request.method === method && match) seen.push(pathname);
  });
  return seen;
}

/** The next `times` answers of `method path` fail (500, or the status and code given). */
function failNext(
  method: 'post' | 'patch',
  path: string,
  times = 1,
  answer: { status: number; code: string; message?: string } = {
    status: 500,
    code: 'SERVER_ERROR',
  },
) {
  const state = { left: times };
  server.use(
    http[method](api(path), async ({ request }) => {
      // An Edit block save (confirm: true) is not a check: let it through.
      if (method === 'patch') {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (body.confirm) return undefined;
      }
      if (state.left <= 0) return undefined;
      state.left -= 1;
      await delay(20);
      return HttpResponse.json(
        { error_code: answer.code, message: answer.message ?? 'Server error' },
        { status: answer.status },
      );
    }),
  );
  return state;
}

/** Desktop New block, 4–5 PM today (no bookings) with the court picked last: one check. */
async function desktopWithFailedCheck(times = 1) {
  const user = userEvent.setup();
  renderPage();
  const panel = await screen.findByRole('region', { name: 'New block' });
  fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
  fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
  const state = failNext('post', '/admin/blocks/preview', times);
  const previews = count('POST', '/admin/blocks/preview');
  await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
  const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
  expect(alert).toHaveTextContent(OUR_SIDE);
  const save = within(panel).getByRole('button', { name: 'Block court' });
  expect(save).toHaveAttribute('aria-disabled', 'true');
  return { user, panel, alert, save, previews, state };
}

describe('F-02 New block (desktop panel): a failed clash check can be tried again', () => {
  it('has a Try again in the clash summary that checks again and turns the save on', async () => {
    const { user, panel, alert, save, previews } = await desktopWithFailedCheck();
    const posts = count('POST', '/admin/blocks');
    expect(previews).toHaveLength(1);
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(previews).toHaveLength(2);
    expect(within(panel).queryByRole('alert')).toBeNull();
    // Focus was on Try again, which has gone: it moves to what the check found, not <body>.
    await waitFor(() =>
      expect(document.activeElement).toHaveTextContent('No one has booked these times'),
    );
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'));
    await user.click(save);
    expect(await screen.findByText(/^Court blocked\./)).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it('checks again when the reason is edited after the failure', async () => {
    const { user, panel, save, previews } = await desktopWithFailedCheck();
    const posts = count('POST', '/admin/blocks');
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(previews.length).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'));
    await user.click(save);
    expect(await screen.findByText(/^Court blocked\./)).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it('a Try again that fails again keeps the message, says so, and one tap sends one check', async () => {
    const { user, panel, alert, save, previews } = await desktopWithFailedCheck(2);
    const button = within(alert).getByRole('button', { name: 'Try again' });
    await user.dblClick(button);
    expect(
      await within(panel).findByText("Still couldn't check.", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(previews).toHaveLength(2);
    expect(within(panel).getByRole('alert')).toHaveTextContent(OUR_SIDE);
    expect(save).toHaveAttribute('aria-disabled', 'true');
    // The server is back: the next tap works.
    await user.click(within(panel).getByRole('button', { name: 'Try again' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(previews).toHaveLength(3);
  });

  it('a new time after the failure checks only the new time (no extra check of the old one)', async () => {
    const { panel, previews } = await desktopWithFailedCheck();
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '16:30' } });
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    await delay(100);
    expect(previews).toHaveLength(2);
  });

  it('a refusal of the times themselves (422) offers no Try again and the reason does not resend it', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
    failNext('post', '/admin/blocks/preview', 5, {
      status: 422,
      code: 'INVALID_BLOCK_RANGE',
      message: 'This block starts in the past.',
    });
    const previews = count('POST', '/admin/blocks/preview');
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    expect(alert).toHaveTextContent('This block starts in the past.');
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    await delay(100);
    expect(previews).toHaveLength(1);
    expect(within(panel).getByRole('button', { name: 'Block court' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('a check that cannot reach the server (offline) offers Try again too', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
    let offline = true;
    server.use(
      http.post(api('/admin/blocks/preview'), () => (offline ? HttpResponse.error() : undefined)),
    );
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    offline = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
  });
});

describe('F-02 New block (phone wizard, step 3): the same', () => {
  beforeEach(() => setViewport(PHONE));

  async function wizardWithFailedCheck() {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /new block/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New block' });
    await user.click(await within(dialog).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Next: when' }));
    await within(dialog).findByLabelText('Starts');
    // The check of 4–5 PM fails (3–4 PM, while the start equals the end, is never checked).
    failNext('post', '/admin/blocks/preview', 1);
    const previews = count('POST', '/admin/blocks/preview');
    fireEvent.change(within(dialog).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(dialog).getByLabelText('Ends'), { target: { value: '17:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Next: reason & check' }));
    await within(dialog).findByText('Step 3 of 3');
    const alert = await within(dialog).findByRole('alert', undefined, { timeout: 3000 });
    expect(alert).toHaveTextContent(OUR_SIDE);
    return { user, dialog, alert, previews };
  }

  it('Try again in step 3 checks again and the block can be saved', async () => {
    const { user, dialog } = await wizardWithFailedCheck();
    const posts = count('POST', '/admin/blocks');
    const save = within(dialog).getByRole('button', { name: 'Block court' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(
      await within(dialog).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Reason students will see'), {
      target: { value: 'Coaching' },
    });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'));
    await user.click(save);
    expect(await screen.findByText(/^Court blocked\./)).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it('editing the reason in step 3 checks again', async () => {
    const { user, dialog } = await wizardWithFailedCheck();
    await user.type(within(dialog).getByLabelText('Reason students will see'), 'Coaching');
    expect(
      await within(dialog).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Block court' })).not.toHaveAttribute(
        'aria-disabled',
      ),
    );
  });
});

describe('F-02 Edit block: the same', () => {
  async function editWithFailedCheck() {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college final' },
    });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    failNext('patch', '/admin/blocks/:id', 1);
    // 4–5:30 PM instead of 4–6 PM in two days (6–7 PM is another block's).
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:30' } });
    const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    expect(alert).toHaveTextContent(OUR_SIDE);
    expect(within(panel).getByRole('button', { name: /^Save/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    return { user, panel, alert };
  }

  it('Try again checks again', async () => {
    const { user, panel, alert } = await editWithFailedCheck();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(panel).queryByRole('alert')).toBeNull(), { timeout: 3000 });
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: /^Save/ })).not.toHaveAttribute(
        'aria-disabled',
      ),
    );
  });

  it('editing the reason checks again', async () => {
    const { user, panel } = await editWithFailedCheck();
    await user.type(within(panel).getByLabelText('Reason students will see'), '!');
    await waitFor(() => expect(within(panel).queryByRole('alert')).toBeNull(), { timeout: 3000 });
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: /^Save/ })).not.toHaveAttribute(
        'aria-disabled',
      ),
    );
  });
});
