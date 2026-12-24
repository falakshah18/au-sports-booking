import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { toIstDateString } from '@/lib/time';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Round 2 of the #354 review (editors-r2-2, -r2-3, -r2-4, -r2-5), Privacy notice: every
 * control that goes away or turns itself off when it works must leave keyboard focus on the page,
 * never on <body> (WCAG 2.4.3), and a retry that fails must say so.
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
  return renderApp('/admin/privacy', { persona: 'super_admin', queryClient: createQueryClient() });
}
const editor = () =>
  screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The notice/ }, WAIT);
const heading = () => screen.getByRole('heading', { level: 1, name: 'Privacy notice' });
const setText = (box: HTMLElement, text: string) =>
  fireEvent.change(box, { target: { value: text } });

/** GET /admin/privacy fails while `failing.on` is true (offline). */
function failGets() {
  const failing = { on: true };
  server.use(
    http.get(api('/admin/privacy'), () => (failing.on ? HttpResponse.error() : undefined)),
  );
  return failing;
}

/** Someone else publishes from another device: the open page doesn't know yet. */
function publishedElsewhere(body: string) {
  const day = toIstDateString(mockNow());
  const taken = new Set(db.privacyVersions.map((row) => row.version));
  let version = day;
  for (let n = 2; taken.has(version); n++) version = `${day}.${n}`;
  db.privacyVersions.push({
    version,
    body,
    published_at: mockNow().toISOString(),
    published_by_name: 'Ravi Kumar',
  });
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
  await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
  const notice = await screen.findByText(/Couldn.t refresh/, undefined, WAIT);
  return { failing, notice: notice.closest<HTMLElement>('[role="status"]')! };
}

describe('Privacy notice — "Couldn\'t refresh" Try again', () => {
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
          "Still couldn't refresh — showing the notice as last loaded.",
        ),
      WAIT,
    );
    expect(again).not.toHaveAttribute('aria-busy');
    expect(again).toHaveFocus();
  });
});

describe('Privacy notice — the page that could not load', () => {
  it('Try again that fails says so; one that works leaves focus on the page heading', async () => {
    const failing = failGets();
    const view = open();
    expect(
      await screen.findByText("We couldn't load the privacy notice", undefined, WAIT),
    ).toBeVisible();
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText("Still couldn't load the privacy notice", undefined, WAIT),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    failing.on = false;
    await press(view.user, screen.getByRole('button', { name: 'Try again' }));
    await editor();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Privacy notice — dismissing "Your unsaved changes are back"', () => {
  it('moves focus to the page heading, not <body>', async () => {
    const view = open();
    setText(await editor(), '## Mine\nMy draft.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fprivacy', { replace: true }));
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

describe('Privacy notice — after publishing', () => {
  it('keyboard: Publish turns off once the notice is published; focus moves to the page heading, not <body>', async () => {
    const view = open();
    setText(await editor(), '## Mine\nMy text.');
    await press(
      view.user,
      within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0],
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Publish the new privacy notice?',
    });
    await press(view.user, within(dialog).getByRole('button', { name: 'Publish new version' }));
    expect(await screen.findByText(/^Published version /, undefined, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(
      within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0],
    ).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

/*
 * Round 3 (editors-r3-3, -r3-4): automatic refetches (the network coming back, returning to the
 * tab) still swapped the "We couldn't load" message for the skeleton, and a notice that went away
 * on its own took the focused Try again with it, so focus fell to <body>. And (editors-r3-2) a
 * refetch that shows a colleague's version turned the focused Publish off with `disabled`.
 */
describe('Privacy notice — automatic refetches', () => {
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
      await screen.findByText("We couldn't load the privacy notice", undefined, WAIT),
    ).toBeVisible();
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    reconnect();
    await waitFor(() =>
      expect(view.queryClient.getQueryState(queryKeys.admin.privacy)?.fetchStatus).toBe('fetching'),
    );
    expect(again).toBeInTheDocument();
    expect(again).toHaveFocus();
    await waitFor(
      () =>
        expect(view.queryClient.getQueryState(queryKeys.admin.privacy)?.fetchStatus).toBe('idle'),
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
      view.queryClient.invalidateQueries({
        queryKey: queryKeys.admin.privacy,
        refetchType: 'none',
      }),
    );
    reconnect();
    await waitFor(() => expect(notice).not.toBeInTheDocument(), WAIT);
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it("a refetch that shows a colleague's notice keeps focus on Publish (aria-disabled, not disabled)", async () => {
    const view = open();
    setText(await editor(), '## Mine\nMy draft.');
    const publish = within(screen.getByRole('main')).getAllByRole('button', {
      name: 'Publish new version',
    })[0];
    publish.focus();
    publishedElsewhere('## Theirs\nTheir notice.');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    expect(await screen.findByText(/Someone else published a new privacy notice/)).toBeVisible();
    expect(publish).not.toBeDisabled();
    expect(publish).toHaveAttribute('aria-disabled', 'true');
    expect(publish).toHaveFocus();
    await view.user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('"Your unsaved changes are back" going away by itself (a colleague published the same text) leaves focus on the heading', async () => {
    const view = open();
    setText(await editor(), '## Same\nSame text.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fprivacy', { replace: true }));
    view.unmount();
    const again = open();
    await editor();
    const banner = screen.getByText(RESTORED).closest<HTMLElement>('[role="status"]')!;
    within(banner).getByRole('button', { name: 'Dismiss' }).focus();
    publishedElsewhere('## Same\nSame text.');
    await act(() => again.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    await waitFor(() => expect(screen.queryByText(RESTORED)).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});
