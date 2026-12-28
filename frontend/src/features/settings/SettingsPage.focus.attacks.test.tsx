import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Round 2 of the #354 review (editors-r2-2, -r2-3, -r2-4), Booking rules: every control that goes
 * away when it works must leave keyboard focus on the page, never on <body> (WCAG 2.4.3), and a
 * retry that fails must say so. The "Saved — please note" Dismiss had the same fault (on main).
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  sessionStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const WAIT = { timeout: 5_000 };
const RESTORED = 'Your unsaved changes are back';

function open() {
  return renderApp('/admin/settings', { persona: 'super_admin', queryClient: createQueryClient() });
}
const length = () =>
  screen.findByRole<HTMLInputElement>('spinbutton', { name: 'Each booking lasts' }, WAIT);
const heading = () => screen.getByRole('heading', { level: 1, name: 'Booking rules' });
async function typeNumber(user: ReturnType<typeof open>['user'], box: HTMLElement, value: string) {
  await user.clear(box);
  await user.type(box, value);
}

function failGets() {
  const failing = { on: true };
  server.use(
    http.get(api('/admin/settings'), () => (failing.on ? HttpResponse.error() : undefined)),
  );
  return failing;
}

async function press(user: ReturnType<typeof open>['user'], button: HTMLElement) {
  button.focus();
  expect(button).toHaveFocus();
  await user.keyboard('{Enter}');
}

async function couldntRefresh(view: ReturnType<typeof open>) {
  await length();
  const failing = failGets();
  await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
  const notice = await screen.findByText(/Couldn.t refresh/, undefined, WAIT);
  return { failing, notice: notice.closest<HTMLElement>('[role="status"]')! };
}

describe('Booking rules — "Couldn\'t refresh" Try again', () => {
  it('works: the notice goes and focus moves to the page heading, not <body>', async () => {
    const view = open();
    const { failing, notice } = await couldntRefresh(view);
    failing.on = false;
    await press(view.user, within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(notice).not.toBeInTheDocument(), WAIT);
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('fails again: it shows it is trying, then says it still could not, and keeps focus', async () => {
    const view = open();
    const { notice } = await couldntRefresh(view);
    const again = within(notice).getByRole('button', { name: 'Try again' });
    await press(view.user, again);
    await waitFor(() => expect(again).toHaveAttribute('aria-busy', 'true'));
    expect(notice).toHaveTextContent('Trying again…');
    await waitFor(
      () =>
        expect(notice).toHaveTextContent(
          "Still couldn't refresh — showing the rules as last loaded.",
        ),
      WAIT,
    );
    expect(again).not.toHaveAttribute('aria-busy');
    expect(again).toHaveFocus();
  });
});

describe('Booking rules — the page that could not load', () => {
  it('Try again that fails says so; one that works leaves focus on the page heading', async () => {
    const failing = failGets();
    const view = open();
    expect(
      await screen.findByText("We couldn't load the booking rules", undefined, WAIT),
    ).toBeVisible();
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText("Still couldn't load the booking rules", undefined, WAIT),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    failing.on = false;
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    await length();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Booking rules — banners dismissed from the keyboard', () => {
  it('"Your unsaved changes are back": focus moves to the page heading, not <body>', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    view.unmount();
    const again = open();
    await length();
    const banner = screen.getByText(RESTORED).closest<HTMLElement>('[role="status"]')!;
    await press(again.user, within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('"Saved — please note": focus moves to the page heading, not <body>', async () => {
    const view = open();
    await length();
    await typeNumber(
      view.user,
      screen.getByRole('spinbutton', { name: 'Different courts per student per day' }),
      '2',
    );
    await view.user.click(screen.getByRole('button', { name: 'Save changes' }));
    const note = (
      await screen.findByText('Saved — please note', undefined, WAIT)
    ).closest<HTMLElement>('[role="status"]')!;
    await press(view.user, within(note).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Saved — please note')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Booking rules — Reload that fails', () => {
  it('says it still could not refresh, keeps the message, and keeps focus on Reload', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    db.settings = {
      ...db.settings,
      expiry_reminder_days: 14,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await view.user.click(screen.getByRole('button', { name: 'Save changes' }));
    const alert = await screen.findByRole('alert', undefined, WAIT);
    const reload = within(alert).getByRole('button', { name: 'Reload the rules' });
    failGets();
    await press(view.user, reload);
    const notice = (
      await screen.findByText(/Still couldn't refresh/, undefined, WAIT)
    ).closest<HTMLElement>('[role="status"]')!;
    expect(notice).toHaveTextContent("Still couldn't refresh — showing the rules as last loaded.");
    expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed the booking rules');
    expect(reload).toHaveFocus();
  });
});

/*
 * Round 3 (editors-r3-2): Save was turned off with the native `disabled` while it had focus when
 * a background refetch showed a colleague's save, and a disabled button drops focus to <body>.
 * Save is aria-disabled now: it keeps focus, says why, and a tap does nothing.
 */
describe('Booking rules — Save turned off under focus by a refetch (editors-r3-2)', () => {
  it('keeps focus, is aria-disabled (not disabled), and a press sends nothing', async () => {
    let patches = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH') patches++;
    });
    const view = open();
    await typeNumber(view.user, await length(), '90');
    const save = screen.getByRole('button', { name: 'Save changes' });
    save.focus();
    db.settings = {
      ...db.settings,
      expiry_reminder_days: 14,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed');
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toHaveTextContent(
      'Reload the rules before saving',
    );
    await view.user.keyboard('{Enter}');
    await view.user.click(save);
    expect(patches).toBe(0);
  });
});

/*
 * Round 3 (editors-r3-3, -r3-4): automatic refetches (the network coming back, returning to the
 * tab) still swapped the "We couldn't load" message for the skeleton, and a notice that went away
 * on its own took the focused Try again with it, so focus fell to <body>. And (editors-r3-2) a
 * refetch that shows a colleague's version turned the focused Publish off with `disabled`.
 */
describe('Booking rules — automatic refetches', () => {
  afterEach(() => onlineManager.setOnline(true));

  /** The device goes offline and comes back: TanStack refetches what is stale by itself. */
  const reconnect = () =>
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });

  it('could not load: a reconnect keeps the message and the focused Try again; once it loads, focus is on the heading', async () => {
    const failing = failGets();
    const view = open();
    expect(
      await screen.findByText("We couldn't load the booking rules", undefined, WAIT),
    ).toBeVisible();
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    reconnect();
    await waitFor(() =>
      expect(view.queryClient.getQueryState(queryKeys.admin.settings)?.fetchStatus).toBe(
        'fetching',
      ),
    );
    expect(again).toBeInTheDocument();
    expect(again).toHaveFocus();
    await waitFor(
      () =>
        expect(view.queryClient.getQueryState(queryKeys.admin.settings)?.fetchStatus).toBe('idle'),
      WAIT,
    );
    expect(again).toBeInTheDocument();
    expect(again).toHaveFocus();
    failing.on = false;
    reconnect();
    await length();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('"Couldn\'t refresh": the network coming back refreshes by itself; focus on Try again moves to the heading', async () => {
    const view = open();
    const { failing, notice } = await couldntRefresh(view);
    within(notice).getByRole('button', { name: 'Try again' }).focus();
    failing.on = false;
    await act(() =>
      view.queryClient.invalidateQueries({
        queryKey: queryKeys.admin.settings,
        refetchType: 'none',
      }),
    );
    reconnect();
    await waitFor(() => expect(notice).not.toBeInTheDocument(), WAIT);
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('"Your unsaved changes are back" going away by itself (Ravi saved the same value) leaves focus on the heading', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fsettings', { replace: true }));
    view.unmount();
    const again = open();
    await length();
    const banner = screen.getByText(RESTORED).closest<HTMLElement>('[role="status"]')!;
    within(banner).getByRole('button', { name: 'Dismiss' }).focus();
    db.settings = {
      ...db.settings,
      slot_duration_mins: 90,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await act(() => again.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(screen.queryByText(RESTORED)).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('the stale message going away by itself (Ravi saved the same value) moves focus off its Reload to the heading', async () => {
    const view = open();
    const slot = await length();
    await typeNumber(view.user, slot, '90');
    db.settings = {
      ...db.settings,
      expiry_reminder_days: 14,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    const alert = await screen.findByRole('alert');
    within(alert).getByRole('button', { name: 'Reload the rules' }).focus();
    db.settings = {
      ...db.settings,
      slot_duration_mins: 90,
      updated_at: '2026-12-11T14:30:00+05:30',
    };
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('the save bar going away by itself (Ravi saved the same value) with focus on Save: focus goes to the heading', async () => {
    const view = open();
    await typeNumber(view.user, await length(), '90');
    const save = screen.getByRole('button', { name: 'Save changes' });
    save.focus();
    db.settings = {
      ...db.settings,
      slot_duration_mins: 90,
      updated_by_name: 'Ravi Desai',
      updated_at: '2026-12-11T14:25:00+05:30',
    };
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.settings }));
    await waitFor(() => expect(save).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('Discard while a save is on its way: aria-disabled, keeps focus, and does nothing', async () => {
    let release: () => void = () => {};
    server.use(
      http.patch(api('/admin/settings'), async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return undefined;
      }),
    );
    const view = open();
    await typeNumber(view.user, await length(), '90');
    const discard = screen.getByRole('button', { name: 'Discard' });
    // Save by mouse in Safari (no focus on Save): focus stays on Discard.
    discard.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(discard).toHaveAttribute('aria-disabled', 'true'));
    expect(discard).not.toBeDisabled();
    expect(discard).toHaveFocus();
    await view.user.keyboard('{Enter}');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
    release();
    expect(await screen.findByText(/Booking rules saved/, undefined, WAIT)).toBeVisible();
    expect(db.settings.slot_duration_mins).toBe(90);
  });
});
