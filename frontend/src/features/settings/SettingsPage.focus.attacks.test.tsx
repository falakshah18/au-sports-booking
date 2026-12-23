import { act, screen, waitFor, within } from '@testing-library/react';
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
  screen.findByRole<HTMLSelectElement>('combobox', { name: 'Each booking lasts' }, WAIT);
const heading = () => screen.getByRole('heading', { level: 1, name: 'Booking rules' });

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
    await view.user.selectOptions(await length(), '90');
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
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Different courts per student per day' }),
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
    await view.user.selectOptions(await length(), '90');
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
