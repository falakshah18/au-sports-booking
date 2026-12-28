import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { DRAFT_PREFIX } from '@/lib/useSessionDraft';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Round 1 of the #354 review (editors-1, -2, -4, -5, -6, -7), Booking rules. A rule changed and
 * changed back stayed in the kept draft: no save bar and no leave prompt, but after another Super
 * admin saved, it came back as "You changed 1 rule" with "Your unsaved changes are back", and
 * Reload then Save quietly put the old value back over theirs. The same happened in one visit after
 * a 409. A failed background refetch swapped the page for "We couldn't load…", and focus fell to
 * <body> after Reload. The second Super admin (Ravi) is the mock API's settings changing meanwhile.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  sessionStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const KEY = `${DRAFT_PREFIX}settings:u-sonia`;
const STALE = 'Someone else changed the booking rules';
const RESTORED = 'Your unsaved changes are back';
const WAIT = { timeout: 5_000 };

function open(queryClient = createQueryClient()) {
  return renderApp('/admin/settings', { persona: 'super_admin', queryClient });
}
const length = () =>
  screen.findByRole<HTMLInputElement>('spinbutton', { name: 'Each booking lasts' }, WAIT);
const reminder = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Reminder before access ends' });
const renewal = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Approved access renews every' });
const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const saveButton = () => screen.getByRole('button', { name: 'Save changes' });
const heading = () => screen.getByRole('heading', { level: 1, name: 'Booking rules' });
async function typeNumber(user: ReturnType<typeof open>['user'], box: HTMLElement, value: string) {
  await user.clear(box);
  await user.type(box, value);
}

/** Ravi saves from his own device: the open page doesn't know yet. */
function raviSaves(changes: Partial<typeof db.settings>, at: string) {
  db.settings = { ...db.settings, ...changes, updated_by_name: 'Ravi Desai', updated_at: at };
}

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

async function leave(router: ReturnType<typeof open>['router']) {
  await act(() => router.navigate('/admin'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
}

async function comeBack(view: ReturnType<typeof open>) {
  await act(() => view.queryClient.invalidateQueries({ queryKey: queryKeys.admin.settings }));
  await act(() => view.router.navigate('/admin/settings'));
  return length();
}

describe('Booking rules — a rule changed and changed back is not an edit', () => {
  it('60 → 90 → 60: no save bar, nothing kept, no prompt on leaving', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    await typeNumber(view.user, slot, '60');
    expect(saveBar()).not.toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await leave(view.router);
  });

  it('the renewal box typed back to the saved number is not an edit either', async () => {
    const view = open();
    await length();
    const box = renewal();
    await view.user.clear(box);
    await view.user.type(box, '12');
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    await view.user.clear(box);
    await view.user.type(box, '6');
    expect(box).toHaveValue(6);
    expect(saveBar()).not.toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('two Super admins: changed back, leave, Ravi saves 45, come back: 45 shows, nothing "back", nothing to save', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, slot, '60');
    await leave(view.router);
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    const again = await comeBack(view);
    await waitFor(() => expect(again).toHaveValue(45));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(45);
  });

  it('the same after a reload of the tab', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, slot, '60');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    view.unmount();
    open();
    const again = await length();
    expect(again).toHaveValue(45);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
  });
});

describe('Booking rules — Reload keeps only what was really changed (editors-7)', () => {
  it('slot 60 → 90 → 60 and reminder 14; Ravi saves 45; 409; Reload shows 45 and Save keeps it', async () => {
    const bodies = patchBodies();
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, slot, '60');
    await typeNumber(view.user, reminder(), '14');
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await view.user.click(saveButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(STALE);

    await view.user.click(within(alert).getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(45);
    expect(reminder()).toHaveValue(14);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    await view.user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(45);
    expect(db.settings.expiry_reminder_days).toBe(14);
    expect(bodies.at(-1)).toEqual({
      expiry_reminder_days: 14,
      based_on_updated_at: '2026-12-11T14:25:00+05:30',
    });
  });

  it('the same when a refetch (not a 409) shows Ravi’s save first', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, slot, '60');
    await typeNumber(view.user, reminder(), '14');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    const alert = await screen.findByRole('alert');
    await view.user.click(within(alert).getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(45);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
  });

  it('Ravi saves the same value I picked: it is no longer my edit, and his next change does not bring it back', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ slot_duration_mins: 90 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(saveBar()).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:30:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(slot).toHaveValue(45));
    expect(saveBar()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Ravi saves one of my two edits: only the other stays, still marked out of date', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, reminder(), '14');
    raviSaves({ expiry_reminder_days: 14 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    expect(slot).toHaveValue(90);
  });
});

describe('Booking rules — a background refetch that fails', () => {
  it('keeps the rules, the edits, the save bar and the leave guard, and says it could not refresh', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    server.use(http.get(api('/admin/settings'), () => HttpResponse.error()));
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.settings)?.status).toBe('error'),
      WAIT,
    );
    expect(screen.queryByText("We couldn't load the booking rules")).not.toBeInTheDocument();
    expect(slot).toBeInTheDocument();
    expect(slot).toHaveValue(90);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    expect(screen.getByText(/Couldn.t refresh/)).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('Reload that fails offline keeps the 409 message and Save off', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ expiry_reminder_days: 14 }, '2026-12-11T14:25:00+05:30');
    await view.user.click(saveButton());
    const alert = await screen.findByRole('alert');
    server.use(http.get(api('/admin/settings'), () => HttpResponse.error()));
    await view.user.click(within(alert).getByRole('button', { name: 'Reload the rules' }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.settings)?.status).toBe('error'),
      WAIT,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('Booking rules — focus after Reload', () => {
  it('keyboard: Reload the rules moves focus to the page heading, never <body>', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ expiry_reminder_days: 14 }, '2026-12-11T14:25:00+05:30');
    await view.user.click(saveButton());
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
    await view.user.tab();
    expect(within(alert).getByRole('button', { name: 'Reload the rules' })).toHaveFocus();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Booking rules — a kept draft that is not a draft', () => {
  it.each([
    ['edits is a string', JSON.stringify({ edits: 'x', validityText: null, base: null })],
    ['edits is empty', JSON.stringify({ edits: {}, validityText: null, base: null })],
    ['base is a number', JSON.stringify({ edits: { slot_duration_mins: 90 }, base: 5 })],
  ])('%s: the page opens on the saved rules', async (_what, raw) => {
    sessionStorage.setItem(KEY, raw);
    open();
    const slot = await length();
    expect(slot).toHaveValue(60);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
  });

  it('a kept renewal box that was not a number comes back as typed, still refused', async () => {
    const view = open();
    await length();
    fireEvent.change(renewal(), { target: { value: '61' } });
    expect(saveBar()).toHaveTextContent('Fix the highlighted rule before saving.');
    view.unmount();
    open();
    await length();
    expect(renewal()).toHaveValue(61);
    expect(saveBar()).toHaveTextContent('Fix the highlighted rule before saving.');
    expect(screen.getByText(RESTORED)).toBeVisible();
  });
});

describe('Booking rules — break it', () => {
  it('a kept draft the server has caught up with: nothing "back", nothing to save, nothing kept', async () => {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        edits: { slot_duration_mins: 90 },
        validityText: null,
        base: '2026-12-01T11:30:00+05:30',
      }),
    );
    raviSaves({ slot_duration_mins: 90 }, '2026-12-11T14:25:00+05:30');
    open();
    const slot = await length();
    expect(slot).toHaveValue(90);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
  });

  it('a restored draft changed back, then a new edit: it is not called "back" again', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    view.unmount();
    const again = open();
    const slot = await length();
    expect(screen.getByText(RESTORED)).toBeVisible();
    await typeNumber(again.user, slot, '60');
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    await typeNumber(again.user, reminder(), '14');
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });

  it('the rules cannot load and a kept draft is waiting: closing the tab asks, Try again brings it back', async () => {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        edits: { slot_duration_mins: 90 },
        validityText: null,
        base: '2026-12-01T11:30:00+05:30',
      }),
    );
    let fail = true;
    server.use(http.get(api('/admin/settings'), () => (fail ? HttpResponse.error() : undefined)));
    const view = open();
    expect(
      await screen.findByText("We couldn't load the booking rules", undefined, WAIT),
    ).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fail = false;
    await view.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await length()).toHaveValue(90);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
  });
});

/*
 * Round 2 (editors-r2-1): each edited rule keeps the value it was started from. A rule changed
 * back after a refetch has shown a colleague's save of it gives way to their value, at once and on
 * Reload, and Save does not send it.
 */
describe('Booking rules — a rule changed back after a colleague’s save is shown (editors-r2-1)', () => {
  it('only that rule: it stays as set (Save off) while on this version; signed out and back, it gives way to Ravi’s 45 and nothing is sent', async () => {
    const bodies = patchBodies();
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    expect(slot).toHaveValue(90);
    // Set back to where it started: not cut short in the middle of a change (round 5).
    await typeNumber(view.user, slot, '60');
    expect(slot).toHaveValue(60);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    view.unmount();
    open();
    const again = await length();
    expect(again).toHaveValue(45);
    expect(saveBar()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    expect(bodies).toEqual([]);
    expect(db.settings.slot_duration_mins).toBe(45);
  });

  it('with another rule changed: Reload shows Ravi’s 45 and Save sends only the other rule', async () => {
    const bodies = patchBodies();
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    await typeNumber(view.user, reminder(), '14');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    const alert = await screen.findByRole('alert');
    await typeNumber(view.user, slot, '60');
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    await view.user.click(within(alert).getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(45);
    expect(reminder()).toHaveValue(14);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    await view.user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies).toEqual([
      { expiry_reminder_days: 14, based_on_updated_at: '2026-12-11T14:25:00+05:30' },
    ]);
    expect(db.settings.slot_duration_mins).toBe(45);
  });

  it('after Reload the rule starts from Ravi’s value: set back to 45 it is no edit, set to 60 it is one', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await view.user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Reload the rules' }),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(90);
    await typeNumber(view.user, slot, '60');
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    await typeNumber(view.user, slot, '45');
    expect(saveBar()).not.toBeInTheDocument();
  });

  it('a kept draft comes back after Ravi’s save: the rule set back gives way to his value on Reload', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    view.unmount();
    const again = open();
    const slot = await length();
    expect(slot).toHaveValue(90);
    await typeNumber(again.user, slot, '60');
    expect(slot).toHaveValue(60);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    await again.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(45);
    expect(saveBar()).not.toBeInTheDocument();
  });

  it('a kept draft from before this change (no starting values) still opens and saves', async () => {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        edits: { slot_duration_mins: 90 },
        validityText: null,
        base: '2026-12-01T11:30:00+05:30',
      }),
    );
    const view = open();
    const slot = await length();
    expect(slot).toHaveValue(90);
    expect(saveBar()).toHaveTextContent('You changed 1 rule');
    await view.user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(90);
  });
});

/*
 * Round 3 (editors-r3-1): the starting-value check (editors-r2-1) cut typing short. While Ravi's
 * save of the same rule shows, a keystroke that passed through the starting value dropped the edit
 * and the box jumped to his value. Round 5 (editors-r4-2 to -r4-4): leaving the box dropped it,
 * which took the Reload being pressed away, and arrow keys through a select were still cut short.
 * One rule for every rule now: set back to where it started, it gives way only on Reload, when the
 * server's rules change again, or on coming back to the page; never on a keystroke or a blur.
 */
describe('Booking rules — typing while a colleague’s save of the same rule shows (editors-r3-1)', () => {
  async function staleRenewal(view: ReturnType<typeof open>) {
    await length();
    const box = renewal();
    await view.user.clear(box);
    await view.user.type(box, '9');
    raviSaves({ verification_validity_months: 12 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    expect(box).toHaveValue(9);
    return box;
  }

  it('renewal: typing 6 then 0 gives 60, not his 12 then 120', async () => {
    const view = open();
    const box = await staleRenewal(view);
    await view.user.clear(box);
    await view.user.type(box, '6');
    expect(box).toHaveValue(6);
    await view.user.type(box, '0');
    expect(box).toHaveValue(60);
    expect(screen.queryByText('Approved access must last 1 to 60 months.')).not.toBeInTheDocument();
  });

  it('renewal typed back and the box left: it stays (still on this version), Save off until Reload', async () => {
    const view = open();
    const box = await staleRenewal(view);
    await view.user.clear(box);
    await view.user.type(box, '6');
    await view.user.tab();
    expect(box).toHaveValue(6);
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
  });

  it('renewal typed back to where it started, then Reload: his 12 shows and nothing is sent', async () => {
    const bodies = patchBodies();
    const view = open();
    const box = await staleRenewal(view);
    await typeNumber(view.user, reminder(), '14');
    box.focus();
    fireEvent.change(box, { target: { value: '6' } });
    expect(box).toHaveValue(6);
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(box).toHaveValue(12);
    await view.user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies.at(-1)).toEqual({
      expiry_reminder_days: 14,
      based_on_updated_at: '2026-12-11T14:25:00+05:30',
    });
    expect(db.settings.verification_validity_months).toBe(12);
  });

  it('opening time: the hour passing through where it started does not jump to his time', async () => {
    const view = open();
    await length();
    const opening = screen.getByLabelText('Courts are open from');
    fireEvent.change(opening, { target: { value: '09:00' } });
    raviSaves({ opening_time: '07:00' }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    opening.focus();
    fireEvent.change(opening, { target: { value: '08:00' } });
    expect(opening).toHaveValue('08:00');
    fireEvent.change(opening, { target: { value: '08:30' } });
    expect(opening).toHaveValue('08:30');
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
  });

  it('the only edit typed back, then Reload, in the browser’s order (blur first): the press lands; focus on the heading, nothing sent (editors-r4-2, -r4-3)', async () => {
    const bodies = patchBodies();
    const view = open();
    const box = await staleRenewal(view);
    box.focus();
    fireEvent.change(box, { target: { value: '6' } });
    expect(box).toHaveValue(6);
    // A mouse press blurs the box first, and React renders before the button takes focus.
    act(() => {
      box.blur();
    });
    const reload = screen.getByRole('button', { name: 'Reload the rules' });
    expect(reload).toBeInTheDocument();
    await view.user.click(reload);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(box).toHaveValue(12);
    expect(saveBar()).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
    expect(bodies).toEqual([]);
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
  });

  it('Save pressed after typing back, in the browser’s order: the bar stays under the press (Save is off until Reload)', async () => {
    const view = open();
    const box = await staleRenewal(view);
    box.focus();
    fireEvent.change(box, { target: { value: '6' } });
    act(() => {
      box.blur();
    });
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a typed rule that is a real change stays when the box is left, and Save stays off until Reload', async () => {
    const view = open();
    const box = await staleRenewal(view);
    await view.user.clear(box);
    await view.user.type(box, '24');
    await view.user.tab();
    expect(box).toHaveValue(24);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
  });

  it('a second refetch while typing back (the server changed again) gives way: a server change ends the edit', async () => {
    const view = open();
    const box = await staleRenewal(view);
    box.focus();
    fireEvent.change(box, { target: { value: '6' } });
    expect(box).toHaveValue(6);
    raviSaves({ expiry_reminder_days: 14 }, '2026-12-11T14:30:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(box).toHaveValue(12));
    expect(saveBar()).not.toBeInTheDocument();
  });

  it('a select stepped through where it started from the keyboard keeps going (editors-r4-4)', async () => {
    const view = open();
    await length();
    const select = reminder();
    await typeNumber(view.user, select, '45');
    raviSaves({ expiry_reminder_days: 60 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    // ArrowUp on a closed select in Chrome, Edge and Firefox on Windows: a change per press.
    select.focus();
    fireEvent.change(select, { target: { value: '30' } });
    expect(select).toHaveValue(30);
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    fireEvent.change(select, { target: { value: '21' } });
    expect(select).toHaveValue(21);
    expect(screen.getByRole('alert')).toHaveTextContent(STALE);
    expect(saveBar()).toHaveTextContent('Reload the rules before saving');
  });

  it('a select set back to where it started gives way on Reload (editors-r2-1 kept)', async () => {
    const bodies = patchBodies();
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await screen.findByRole('alert');
    await typeNumber(view.user, slot, '60');
    expect(slot).toHaveValue(60);
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(slot).toHaveValue(45);
    expect(saveBar()).not.toBeInTheDocument();
    expect(bodies).toEqual([]);
  });

  it('a select set back to where it started gives way when the server changes again', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    raviSaves({ slot_duration_mins: 45 }, '2026-12-11T14:25:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await screen.findByRole('alert');
    await typeNumber(view.user, slot, '60');
    raviSaves({ expiry_reminder_days: 14 }, '2026-12-11T14:30:00+05:30');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(slot).toHaveValue(45));
    expect(saveBar()).not.toBeInTheDocument();
  });
});
