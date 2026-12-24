import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { mockNow } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { publishMockTerms, resetMockTerms } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Round 2 of the #354 review (editors-r2-2, -r2-3, -r2-4, -r2-5), Rules & regulations: every
 * control that goes away or turns itself off when it works must leave keyboard focus on the page,
 * never on <body> (WCAG 2.4.3), and a retry that fails must say so.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  resetMockTerms();
  sessionStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const WAIT = { timeout: 5_000 };
const RESTORED = 'Your unsaved changes are back';

function open() {
  return renderApp('/admin/rules', { persona: 'super_admin', queryClient: createQueryClient() });
}
const editor = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ }, WAIT);
const heading = () => screen.getByRole('heading', { level: 1, name: 'Rules & regulations' });
const setText = (box: HTMLElement, text: string) =>
  fireEvent.change(box, { target: { value: text } });

/** GET /admin/terms fails while `failing.on` is true (offline). */
function failGets() {
  const failing = { on: true };
  server.use(http.get(api('/admin/terms'), () => (failing.on ? HttpResponse.error() : undefined)));
  return failing;
}

/** Press a button from the keyboard: focus it, then Enter. */
async function press(user: ReturnType<typeof open>['user'], button: HTMLElement) {
  button.focus();
  expect(button).toHaveFocus();
  await user.keyboard('{Enter}');
}

async function couldntRefresh(view: ReturnType<typeof open>) {
  await editor();
  const failing = failGets();
  await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
  const notice = await screen.findByText(/Couldn.t refresh/, undefined, WAIT);
  return { failing, notice: notice.closest<HTMLElement>('[role="status"]')! };
}

describe('Rules & regulations — "Couldn\'t refresh" Try again', () => {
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

describe('Rules & regulations — the page that could not load', () => {
  it('Try again that fails says so; one that works leaves focus on the page heading', async () => {
    const failing = failGets();
    const view = open();
    expect(
      await screen.findByText("We couldn't load the rules & regulations", undefined, WAIT),
    ).toBeVisible();
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText("Still couldn't load the rules & regulations", undefined, WAIT),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    failing.on = false;
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    await editor();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Rules & regulations — dismissing "Your unsaved changes are back"', () => {
  it('moves focus to the page heading, not <body>', async () => {
    const view = open();
    setText(await editor(), 'My draft rule.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Frules', { replace: true }));
    view.unmount();
    const again = open();
    await editor();
    const banner = screen.getByText(RESTORED).closest<HTMLElement>('[role="status"]')!;
    await press(again.user, within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Rules & regulations — after publishing', () => {
  it('keyboard: Publish turns off once the rules are published; focus moves to the page heading, not <body>', async () => {
    const view = open();
    setText(await editor(), 'Bring water.');
    await press(
      view.user,
      within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await press(view.user, within(dialog).getByRole('button', { name: 'Publish new version' }));
    expect(
      await screen.findByText(/Published version 20\d\d-\d\d-\d\d/, undefined, WAIT),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(
      within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' }),
    ).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Rules & regulations — Reload that fails', () => {
  it('says it still could not refresh, keeps the message, and keeps focus on Reload', async () => {
    const view = open();
    setText(await editor(), 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await press(
      view.user,
      within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await press(view.user, within(dialog).getByRole('button', { name: 'Publish new version' }));
    const reload = await screen.findByRole('button', { name: 'Reload the rules' }, WAIT);
    failGets();
    await press(view.user, reload);
    const notice = (
      await screen.findByText(/Still couldn't refresh/, undefined, WAIT)
    ).closest<HTMLElement>('[role="status"]')!;
    expect(notice).toHaveTextContent("Still couldn't refresh — showing the rules as last loaded.");
    expect(screen.getByText(/Someone else published new rules/)).toBeVisible();
    expect(reload).toHaveFocus();
  });
});

/*
 * Round 3 (editors-r3-3, -r3-4): automatic refetches (the network coming back, returning to the
 * tab) still swapped the "We couldn't load" message for the skeleton, and a notice that went away
 * on its own took the focused Try again with it, so focus fell to <body>. And (editors-r3-2) a
 * refetch that shows a colleague's version turned the focused Publish off with `disabled`.
 */
describe('Rules & regulations — automatic refetches', () => {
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
      await screen.findByText("We couldn't load the rules & regulations", undefined, WAIT),
    ).toBeVisible();
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    reconnect();
    await waitFor(() =>
      expect(view.queryClient.getQueryState(queryKeys.admin.terms)?.fetchStatus).toBe('fetching'),
    );
    expect(again).toBeInTheDocument();
    expect(again).toHaveFocus();
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.terms)?.fetchStatus).toBe('idle'),
      WAIT,
    );
    expect(again).toBeInTheDocument();
    expect(again).toHaveFocus();
    failing.on = false;
    reconnect();
    await editor();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('"Couldn\'t refresh": the network coming back refreshes by itself; focus on Try again moves to the heading', async () => {
    const view = open();
    const { failing, notice } = await couldntRefresh(view);
    within(notice).getByRole('button', { name: 'Try again' }).focus();
    failing.on = false;
    await act(() =>
      view.queryClient.invalidateQueries({ queryKey: queryKeys.admin.terms, refetchType: 'none' }),
    );
    reconnect();
    await waitFor(() => expect(notice).not.toBeInTheDocument(), WAIT);
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it("a refetch that shows a colleague's rules keeps focus on Publish (aria-disabled, not disabled)", async () => {
    const view = open();
    setText(await editor(), 'My draft rule.');
    const publish = within(screen.getByRole('main')).getByRole('button', {
      name: 'Publish new version',
    });
    publish.focus();
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    expect(await screen.findByText(/Someone else published new rules/)).toBeVisible();
    expect(publish).not.toBeDisabled();
    expect(publish).toHaveAttribute('aria-disabled', 'true');
    expect(publish).toHaveFocus();
    await view.user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('"Your unsaved changes are back" going away by itself (a colleague published the same text) leaves focus on the heading', async () => {
    const view = open();
    setText(await editor(), 'Same rule.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Frules', { replace: true }));
    view.unmount();
    const again = open();
    await editor();
    const banner = screen.getByText(RESTORED).closest<HTMLElement>('[role="status"]')!;
    within(banner).getByRole('button', { name: 'Dismiss' }).focus();
    publishMockTerms(['Same rule.'], 'Ravi Kumar', mockNow());
    await act(() => again.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(screen.queryByText(RESTORED)).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('could not load: going back to the tab refetches by itself; the message and focused Try again stay; once it loads, focus is on the heading', async () => {
    const failing = failGets();
    open();
    expect(
      await screen.findByText("We couldn't load the rules & regulations", undefined, WAIT),
    ).toBeVisible();
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    failing.on = false;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(screen.queryByText("We couldn't load the rules & regulations")).toBeVisible();
    expect(again).toHaveFocus();
    await editor();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
    act(() => focusManager.setFocused(undefined));
  });

  it('Discard turned off by a refetch (a colleague published exactly this text) keeps focus', async () => {
    const view = open();
    setText(await editor(), 'Same rule.');
    const discard = screen.getByRole('button', { name: 'Discard changes' });
    discard.focus();
    publishMockTerms(['Same rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(discard).toHaveAttribute('aria-disabled', 'true'));
    expect(discard).not.toBeDisabled();
    expect(discard).toHaveFocus();
    await view.user.keyboard('{Enter}');
    expect(await editor()).toHaveValue('Same rule.');
  });
});
