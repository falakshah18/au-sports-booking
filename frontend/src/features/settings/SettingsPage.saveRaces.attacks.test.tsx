import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { DRAFT_PREFIX } from '@/lib/useSessionDraft';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import SettingsPage from './SettingsPage';

/*
 * Review of #354 (23 Dec 2026), Booking rules:
 * - H1: after a 409 SETTINGS_CHANGED the next edit reset the save, so the "Not saved" message went
 *   away and Save came back on with the old base; every save then hit the 409 again until Reload.
 *   The stale message and the disabled Save now stay until Reload.
 * - H2: a save that succeeded cleared the whole draft, so a rule changed while the save was on its
 *   way was lost. Only what was sent is cleared now; later edits stay as a new unsaved draft on the
 *   saved version.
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
const STALE = 'Someone else changed the booking rules';

function renderPage() {
  const view = renderRoutes(
    [
      { path: '/admin', element: <main id="main">Home</main> },
      {
        path: '/admin/settings',
        element: (
          <main id="main">
            <SettingsPage />
          </main>
        ),
      },
    ],
    {
      session: makeSession(ME),
      queryClient: createTestQueryClient(),
      initialPath: '/admin/settings',
    },
  );
  return { ...view, user: userEvent.setup() };
}

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const saveButton = () => screen.getByRole('button', { name: 'Save changes' });
const length = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Each booking lasts' });
const ahead = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'How far ahead students can book' });
const reminder = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Reminder before access ends' });
async function typeNumber(
  user: ReturnType<typeof renderPage>['user'],
  box: HTMLElement,
  value: string,
) {
  await user.clear(box);
  await user.type(box, value);
}
const renewal = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Approved access renews every' });

/** Every PATCH body sent, in order. */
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

/** Holds every `PATCH /admin/settings` until `release()`, then the mock API answers it. */
function holdSaves() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.patch(api('/admin/settings'), async () => {
      await gate;
      return undefined;
    }),
  );
  return release;
}

/** Ravi saves another rule in his own tab: this page does not know yet. */
function raviSaves() {
  db.settings = {
    ...db.settings,
    expiry_reminder_days: 14,
    updated_by_name: 'Ravi Desai',
    updated_at: '2026-12-11T14:25:00+05:30',
  };
}

async function openWithSlotEdit() {
  const view = renderPage();
  await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
  await typeNumber(view.user, length(), '90');
  return view;
}

describe('Booking rules — a 409 stays until Reload (H1)', () => {
  it('editing after a 409 keeps the message and Save off; Reload clears it and keeps every edit', async () => {
    const { user } = await openWithSlotEdit();
    raviSaves();
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);

    // More edits, of another rule and of the same one: still stale, Save still off.
    await typeNumber(user, ahead(), '2');
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    await typeNumber(user, length(), '120');
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Reload the rules' }),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(length()).toHaveValue(120);
    expect(ahead()).toHaveValue(2);
    expect(reminder()).toHaveValue(14);
    expect(saveButton()).not.toHaveAttribute('aria-disabled');
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings).toMatchObject({
      slot_duration_mins: 120,
      advance_booking_days: 2,
      expiry_reminder_days: 14,
    });
  });

  it('Save never re-sends the old base after a 409: one 409, then nothing until Reload', async () => {
    const bodies = patchBodies();
    const { user } = await openWithSlotEdit();
    raviSaves();
    await user.click(saveButton());
    await screen.findByRole('alert');
    for (const days of ['2', '3', '7']) {
      await typeNumber(user, ahead(), days);
      fireEvent.click(saveButton());
    }
    expect(bodies).toHaveLength(1);
  });

  it('putting every edit back and editing again shows the message again at once', async () => {
    const { user } = await openWithSlotEdit();
    raviSaves();
    await user.click(saveButton());
    await screen.findByRole('alert');
    await typeNumber(user, length(), '60');
    // Nothing changed now: no save bar and no message.
    expect(saveBar()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await typeNumber(user, length(), '45');
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('after Discard, the next edit is still known to be on old rules', async () => {
    const { user } = await openWithSlotEdit();
    raviSaves();
    await user.click(saveButton());
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(saveBar()).not.toBeInTheDocument();
    await typeNumber(user, ahead(), '2');
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['a 500', () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')],
    ['a network failure', () => HttpResponse.error()],
  ])('%s is still cleared by the next edit, as before', async (_label, answer) => {
    let fail = true;
    server.use(http.patch(api('/admin/settings'), () => (fail ? answer() : undefined)));
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    expect(await screen.findByText('Not saved')).toBeInTheDocument();
    fail = false;
    await typeNumber(user, ahead(), '2');
    expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
    expect(saveButton()).not.toHaveAttribute('aria-disabled');
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
  });

  it('an edit while a save is on its way does not free Save: one PATCH at a time', async () => {
    const bodies = patchBodies();
    const release = holdSaves();
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
    await typeNumber(user, ahead(), '2');
    expect(saveButton()).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(saveButton());
    fireEvent.click(saveButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
  });
});

describe('Booking rules — an edit made while saving is kept (H2)', () => {
  it('a rule changed while the save is on its way stays as a new unsaved change on the saved rules', async () => {
    const bodies = patchBodies();
    const release = holdSaves();
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));

    await typeNumber(user, ahead(), '2');
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-busy'));

    // The first save went through; the later edit is still there, unsaved, and can be saved.
    expect(db.settings.slot_duration_mins).toBe(90);
    expect(db.settings.advance_booking_days).not.toBe(2);
    expect(length()).toHaveValue(90);
    expect(ahead()).toHaveValue(2);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Focus stays in the rule being edited; it is not pulled to the heading.
    expect(ahead()).toHaveFocus();

    const savedAt = db.settings.updated_at;
    await user.click(saveButton());
    await waitFor(() => expect(db.settings.advance_booking_days).toBe(2));
    // Based on the version the first save made, so it is not refused as stale.
    expect(bodies).toEqual([
      expect.objectContaining({ slot_duration_mins: 90 }),
      { advance_booking_days: 2, based_on_updated_at: savedAt },
    ]);
    await waitFor(() => expect(saveBar()).not.toBeInTheDocument());
  });

  it('the same rule changed again while saving keeps the newer value', async () => {
    const release = holdSaves();
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
    await typeNumber(user, length(), '120');
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(90);
    await waitFor(() => expect(length()).toHaveValue(120));
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
  });

  it('a rule put back to its old value while saving is kept as a change from the saved value', async () => {
    const release = holdSaves();
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
    await typeNumber(user, length(), '60');
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(90);
    await waitFor(() => expect(saveBar()).toHaveTextContent('You changed 1 rule'));
    expect(length()).toHaveValue(60);
  });

  it('a rule put back to its old value while saving, then another rule changed: both stay as changes (round 5)', async () => {
    const release = holdSaves();
    const { user } = await openWithSlotEdit();
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
    await typeNumber(user, length(), '60');
    await typeNumber(user, reminder(), '14');
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(90);
    await waitFor(() => expect(saveBar()).toHaveTextContent('You changed 2 rules'));
    expect(length()).toHaveValue(60);
    expect(reminder()).toHaveValue(14);
  });

  it('the renewal box typed into while saving keeps what was typed', async () => {
    const release = holdSaves();
    const { user } = renderPage();
    await screen.findByRole('spinbutton', { name: 'Approved access renews every' });
    await user.clear(renewal());
    await user.type(renewal(), '12');
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
    await user.clear(renewal());
    await user.type(renewal(), '18');
    release();
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.verification_validity_months).toBe(12);
    expect(renewal()).toHaveValue(18);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
  });

  it('nothing changed while saving: the whole draft is cleared, as before', async () => {
    const { user } = await openWithSlotEdit();
    expect(sessionStorage.getItem(`${DRAFT_PREFIX}settings:u-sonia`)).not.toBeNull();
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    await waitFor(() => expect(saveBar()).not.toBeInTheDocument());
    expect(sessionStorage.getItem(`${DRAFT_PREFIX}settings:u-sonia`)).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Booking rules' })).toHaveFocus(),
    );
  });

  it('never flashes the "someone else changed" message for its own save', async () => {
    const seen: string[] = [];
    const watcher = new MutationObserver(() => {
      if (document.body.textContent.includes(STALE)) seen.push('stale');
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      const release = holdSaves();
      const { user } = await openWithSlotEdit();
      await user.click(saveButton());
      await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'));
      await typeNumber(user, ahead(), '2');
      release();
      expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
      await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-busy'));
    } finally {
      watcher.disconnect();
    }
    expect(seen).toEqual([]);
  });
});
