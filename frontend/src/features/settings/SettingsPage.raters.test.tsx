import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import SettingsPage from './SettingsPage';

/*
 * Super admin raters, 22 Dec 2026: a cleared time kept Save on (SA-IPH-07, SA-AND-05, SAD-05);
 * rule errors were not linked to their pills (SA-AB-08); two Super admins overwrote each other
 * silently (SA-AB-01, F9); Back or a sidebar link dropped unsaved edits (SA-AB-09, SAD-04); a
 * session that ended mid-edit dropped the draft (SAD-10, SA-AND-19); a double tap sent 2 PATCHes
 * (SA-AND-10, F1); focus fell to <body> after Save (SA-AB-04).
 */

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  sessionStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

const ME = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });

function renderPage(queryClient = createTestQueryClient()) {
  const view = renderRoutes(
    [
      {
        path: '/admin',
        element: <main id="main">Home</main>,
      },
      {
        path: '/admin/settings',
        element: (
          <main id="main">
            <SettingsPage />
          </main>
        ),
      },
      { path: '/login', element: <p>Sign in page</p> },
    ],
    { session: makeSession(ME), queryClient, initialPath: '/admin/settings' },
  );
  return { ...view, user: userEvent.setup(), queryClient };
}

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const saveButton = () => screen.getByRole('button', { name: 'Save changes' });
async function typeNumber(
  user: ReturnType<typeof userEvent.setup>,
  box: HTMLElement,
  value: string,
) {
  await user.clear(box);
  await user.type(box, value);
}
const opening = () => screen.findByLabelText('Courts are open from');
const closing = () => screen.findByLabelText('Courts close at');

function patchBodies() {
  const bodies: Record<string, unknown>[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'PATCH' && request.url.endsWith('/admin/settings'))
      void request
        .clone()
        .json()
        .then((b: Record<string, unknown>) => bodies.push(b));
  });
  return bodies;
}

describe('Booking rules — every time must be filled in', () => {
  it.each([
    ['opening', opening, 'Enter an opening time.'],
    ['closing', closing, 'Enter a closing time.'],
  ])('clearing the %s time shows an error and turns Save off', async (_which, field, message) => {
    renderPage();
    const input = await field();
    fireEvent.change(input, { target: { value: '' } });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(saveBar()).toHaveTextContent('Fix the highlighted rule before saving.');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('only the empty box is marked invalid', async () => {
    renderPage();
    fireEvent.change(await closing(), { target: { value: '' } });
    expect(await closing()).toHaveAttribute('aria-invalid', 'true');
    expect(await opening()).not.toHaveAttribute('aria-invalid');
  });

  it('both cleared names both, and the order check still works once filled', async () => {
    renderPage();
    fireEvent.change(await opening(), { target: { value: '' } });
    fireEvent.change(await closing(), { target: { value: '' } });
    expect(await screen.findByText('Enter an opening and a closing time.')).toBeInTheDocument();
    fireEvent.change(await opening(), { target: { value: '22:00' } });
    fireEvent.change(await closing(), { target: { value: '09:00' } });
    expect(
      await screen.findByText('Opening time must be before closing time.'),
    ).toBeInTheDocument();
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('the error is linked to the pills (a screen reader hears why)', async () => {
    renderPage();
    const input = await closing();
    fireEvent.change(input, { target: { value: '' } });
    const error = await screen.findByText('Enter a closing time.');
    const describedBy = input.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(error.id).not.toBe('');
    expect(describedBy).toContain(error.id);
  });

  it('a bad renewal period is linked to its box too', async () => {
    const { user } = renderPage();
    const box = await screen.findByRole('spinbutton', { name: 'Approved access renews every' });
    await user.clear(box);
    await user.type(box, '61');
    const error = await screen.findByText('Approved access must last 1 to 60 months.');
    expect(box.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
  });
});

describe('Booking rules — two Super admins (optimistic concurrency)', () => {
  it('sends the updated_at the page was opened on', async () => {
    const opened = db.settings.updated_at;
    const bodies = patchBodies();
    const { user } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies).toEqual([{ slot_duration_mins: 90, based_on_updated_at: opened }]);
  });

  it('someone saved first: 409, the edits stay, it says who, Reload keeps the edits', async () => {
    const { user } = renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    await typeNumber(user, length, '90');
    // Ravi saves another rule in his own tab meanwhile.
    db.settings = {
      ...db.settings,
      expiry_reminder_days: 14,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await user.click(saveButton());

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Someone else changed the booking rules');
    expect(banner).toHaveTextContent('Ravi Desai');
    expect(banner).toHaveFocus();
    expect(length).toHaveValue(90);
    expect(saveBar()).toBeInTheDocument();
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
    expect(db.settings.slot_duration_mins).toBe(60);

    await user.click(within(banner).getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    // Ravi's rule shows his value; my edit is still there and can now be saved.
    expect(screen.getByRole('spinbutton', { name: 'Reminder before access ends' })).toHaveValue(14);
    expect(length).toHaveValue(90);
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(90);
    expect(db.settings.expiry_reminder_days).toBe(14);
  });

  it('editing after a 409 keeps the warning and Save off until Reload', async () => {
    const { user } = renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    await typeNumber(user, length, '90');
    db.settings = {
      ...db.settings,
      expiry_reminder_days: 14,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed');

    // A further edit must not hide the 409 and re-enable Save with the stale base.
    await typeNumber(user, length, '120');
    expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a refetch that shows a newer save while editing warns before Save is tried', async () => {
    const { user, queryClient } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    db.settings = {
      ...db.settings,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:30:00+05:30',
    };
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByRole('alert')).toHaveTextContent('Ravi Desai');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('Booking rules — leaving with unsaved edits', () => {
  it('a link away asks first; Keep editing stays, Leave goes', async () => {
    const errors = vi.spyOn(console, 'error');
    const { user, router } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    await act(() => router.navigate('/admin'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/admin/settings');
    expect(screen.getByRole('spinbutton', { name: 'Each booking lasts' })).toHaveValue(90);

    await act(() => router.navigate('/admin'));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Leave without saving',
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    // Leaving on purpose drops the kept draft.
    await act(() => router.navigate('/admin/settings'));
    expect(await screen.findByRole('spinbutton', { name: 'Each booking lasts' })).toHaveValue(60);
    expect(saveBar()).not.toBeInTheDocument();
    // Leaving went once: no "Invalid blocker state transition" thrown during render (23 Dec 2026).
    expect(blockerErrors(errors)).toEqual([]);
    errors.mockRestore();
  });

  it('Back (a POP) is asked about too', async () => {
    const { user, router } = renderPage();
    await act(() => router.navigate('/admin'));
    await act(() => router.navigate('/admin/settings'));
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    await act(() => router.navigate(-1));
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/admin/settings');
  });

  it('nothing changed: leaving is not asked about', async () => {
    const { router } = renderPage();
    await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    await act(() => router.navigate('/admin'));
    expect(router.state.location.pathname).toBe('/admin');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('closing or reloading the tab asks the browser to confirm while there are edits', async () => {
    const { user } = renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    await typeNumber(user, length, '90');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('a session that ends is not blocked, and the draft comes back after signing in', async () => {
    const { user, router } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    // useSessionEvents sends a 401 to /login?next=… with replace.
    await act(() => router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    expect(await screen.findByText('Sign in page')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await act(() => router.navigate('/admin/settings'));
    expect(await screen.findByRole('spinbutton', { name: 'Each booking lasts' })).toHaveValue(90);
    expect(screen.getByText(/We kept the changes you hadn.t saved/)).toBeInTheDocument();
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
  });
});

describe('Booking rules — break it', () => {
  it('a triple tap on Save sends one PATCH', async () => {
    const bodies = patchBodies();
    const { user } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    const save = saveButton();
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
  });

  it('after a save, focus lands on the page heading, not <body>', async () => {
    const { user } = renderPage();
    await typeNumber(
      user,
      await screen.findByRole('spinbutton', { name: 'Each booking lasts' }),
      '90',
    );
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Booking rules' })).toHaveFocus(),
    );
  });

  it('a save that fails offline says so and keeps the edits', async () => {
    server.use(http.patch(api('/admin/settings'), () => HttpResponse.error()));
    const { user } = renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    await typeNumber(user, length, '90');
    await user.click(saveButton());
    expect(await screen.findByText('Not saved')).toBeInTheDocument();
    expect(length).toHaveValue(90);
    expect(saveButton()).not.toHaveAttribute('aria-busy');
  });
});

/** "Invalid blocker state transition" errors React Router logged (a second proceed()). */
function blockerErrors(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((call) =>
    call.some((arg) =>
      String(arg instanceof Error ? arg.message : arg).includes('Invalid blocker state transition'),
    ),
  );
}
