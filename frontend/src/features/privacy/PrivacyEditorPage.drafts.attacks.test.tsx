import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { toIstDateString } from '@/lib/time';
import { DRAFT_PREFIX } from '@/lib/useSessionDraft';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { DEFAULT_NOTICE } from './defaultNotice';

/*
 * Round 1 of the #354 review (editors-1, -2, -3, -5, -6), Privacy notice. A draft the API would
 * store as the text already showing (extra spaces, blank lines) was kept in sessionStorage with no
 * leave prompt, came back as "Your unsaved changes are back" over a colleague's newer version, and
 * Reload then Publish made the old text the latest version. A failed background refetch swapped
 * the editor for "We couldn't load…", and focus fell to <body> after Reload.
 *
 * Reviewer's decision (24 Dec 2026): while the built-in notice is showing (nothing published), the
 * untouched text cannot be published: a new version asks everyone to agree again to what they
 * already accepted (backend/app/schemas/me.py `must_accept`). It becomes the first version only
 * after an edit.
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
const KEY = `${DRAFT_PREFIX}privacy:u-sonia`;
const STALE = /Someone else published a new privacy notice since you opened this page/;
const RESTORED = 'Your unsaved changes are back';
const FIRST_HINT = 'Edit the notice to publish it as the first version.';

function open(queryClient = createQueryClient()) {
  return renderApp('/admin/privacy', { persona: 'super_admin', queryClient });
}
const editor = () =>
  screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The notice/ }, WAIT);
const publishButton = () =>
  within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0];
const discardButton = () => screen.getByRole('button', { name: 'Discard changes' });
const heading = () => screen.getByRole('heading', { level: 1, name: 'Privacy notice' });
const setText = (box: HTMLElement, text: string) =>
  fireEvent.change(box, { target: { value: text } });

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

async function confirmPublish(user: ReturnType<typeof open>['user']) {
  await user.click(publishButton());
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Publish the new privacy notice?',
  });
  await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));
}

async function leave(router: ReturnType<typeof open>['router']) {
  await act(() => router.navigate('/admin'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
}

async function comeBack(view: ReturnType<typeof open>) {
  await act(() => view.queryClient.invalidateQueries({ queryKey: queryKeys.admin.privacy }));
  await act(() => view.router.navigate('/admin/privacy'));
  return editor();
}

describe('Privacy notice — the untouched built-in notice is not published', () => {
  it('Publish is off with a short hint until the text is edited', async () => {
    open();
    const box = await editor();
    expect(box.value).toBe(DEFAULT_NOTICE);
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    const hint = screen.getByText(FIRST_HINT);
    expect(hint).toBeVisible();
    expect(publishButton()).toHaveAccessibleDescription(FIRST_HINT);

    setText(box, `${DEFAULT_NOTICE}\n\nOne more paragraph.`);
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(FIRST_HINT)).not.toBeInTheDocument();
  });

  it('only spaces or blank lines at the ends are not an edit', async () => {
    open();
    const box = await editor();
    setText(box, `  ${DEFAULT_NOTICE.replace(/\n/g, '  \r\n')}\n\n\n`);
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FIRST_HINT)).toBeVisible();
  });

  it('not while the page is out of date: after a 409 and Discard the hint waits for Reload', async () => {
    const view = open();
    setText(await editor(), '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir notice.');
    await confirmPublish(view.user);
    expect(await screen.findByText(STALE)).toBeVisible();
    await view.user.click(discardButton());
    expect(screen.getByText(STALE)).toBeVisible();
    expect(screen.queryByText(FIRST_HINT)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('once a version is published the hint does not show (that text already is on record)', async () => {
    publishedElsewhere('## Published\nThe current text.');
    open();
    await editor();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText(FIRST_HINT)).not.toBeInTheDocument();
  });
});

describe('Privacy notice — a draft that changes nothing is not kept', () => {
  it('built-in text with trailing spaces: no prompt, nothing kept, and a colleague’s first version shows on return', async () => {
    const view = open();
    setText(await editor(), `${DEFAULT_NOTICE}   \n\n`);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await leave(view.router);
    publishedElsewhere('## Theirs\nTheir notice.');
    const again = await comeBack(view);
    await waitFor(() => expect(again.value).toBe('## Theirs\nTheir notice.'));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(db.privacyVersions.map((row) => row.body)).toEqual(['## Theirs\nTheir notice.']);
  });

  it('changed, then put back: the kept copy goes, and a reload of the tab brings nothing back', async () => {
    publishedElsewhere('## Published\nThe current text.');
    const view = open();
    const box = await editor();
    setText(box, '## Published\nThe current text, changed.');
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    setText(box, '## Published  \nThe current text.\n');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(box.value).toBe('## Published  \nThe current text.\n');
    publishedElsewhere('## Newer\nNewer text.');
    view.unmount();
    open();
    const again = await editor();
    await waitFor(() => expect(again.value).toBe('## Newer\nNewer text.'));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('no-op draft open while a refetch shows a newer version: the editor moves to it', async () => {
    publishedElsewhere('## Published\nThe current text.');
    const view = open();
    const box = await editor();
    setText(box, '## Published\nThe current text.\n\n');
    publishedElsewhere('## Theirs\nTheir notice.');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    await waitFor(() => expect(box.value).toBe('## Theirs\nTheir notice.'));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('409, then the text put back: Reload shows their notice, and Publish stays off', async () => {
    publishedElsewhere('## Published\nThe current text.');
    const view = open();
    const box = await editor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir notice.');
    await confirmPublish(view.user);
    expect(await screen.findByText(STALE)).toBeVisible();
    setText(box, '## Published\nThe current text.');
    await view.user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box.value).toBe('## Theirs\nTheir notice.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(db.privacyVersions.at(-1)!.body).toBe('## Theirs\nTheir notice.');
  });
});

describe('Privacy notice — a background refetch that fails', () => {
  it('keeps the editor, the edits and the leave guard, and says it could not refresh', async () => {
    const view = open();
    const box = await editor();
    setText(box, '## Mine\nMy draft.');
    server.use(http.get(api('/admin/privacy'), () => HttpResponse.error()));
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.privacy)?.status).toBe('error'),
      WAIT,
    );
    expect(screen.queryByText("We couldn't load the privacy notice")).not.toBeInTheDocument();
    expect(box).toBeInTheDocument();
    expect(box.value).toBe('## Mine\nMy draft.');
    expect(screen.getByText(/Couldn.t refresh/)).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });
});

describe('Privacy notice — Reload offline', () => {
  it('Reload that fails offline keeps the "someone else published" message and Publish off', async () => {
    const view = open();
    const box = await editor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir notice.');
    await confirmPublish(view.user);
    expect(await screen.findByText(STALE)).toBeVisible();
    server.use(http.get(api('/admin/privacy'), () => HttpResponse.error()));
    await view.user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.privacy)?.status).toBe('error'),
      WAIT,
    );
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(box.value).toBe('## Mine\nMy draft.');
  });
});

describe('Privacy notice — focus after Reload', () => {
  it('keyboard: Reload the notice moves focus to the page heading, never <body>', async () => {
    const view = open();
    const box = await editor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir notice.');
    await confirmPublish(view.user);
    const problem = (await screen.findByText(STALE)).closest<HTMLElement>('[tabindex="-1"]')!;
    await waitFor(() => expect(problem).toHaveFocus());
    await view.user.tab();
    expect(screen.getByRole('button', { name: 'Reload the notice' })).toHaveFocus();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });
});

describe('Privacy notice — a kept draft that is not a draft', () => {
  it.each([
    ['text is an object', JSON.stringify({ text: { a: 1 }, base: 'built-in' })],
    ['no base', JSON.stringify({ text: 'Mine.' })],
  ])('%s: the page opens on the current notice', async (_what, raw) => {
    sessionStorage.setItem(KEY, raw);
    open();
    const box = await editor();
    expect(box.value).toBe(DEFAULT_NOTICE);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });
});

describe('Privacy notice — break it', () => {
  it('a restored draft changed back, then a new edit: it is not called "back" again', async () => {
    const view = open();
    setText(await editor(), '## Mine\nMy draft.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Fprivacy', { replace: true }));
    view.unmount();
    open();
    const box = await editor();
    expect(screen.getByText(RESTORED)).toBeVisible();
    setText(box, DEFAULT_NOTICE);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    setText(box, '## Mine\nSomething new.');
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });

  it('the notice cannot load and a kept draft is waiting: closing the tab asks, Try again brings it back', async () => {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ text: '## Mine\nMy draft.', base: 'built-in', from: DEFAULT_NOTICE }),
    );
    let fail = true;
    server.use(http.get(api('/admin/privacy'), () => (fail ? HttpResponse.error() : undefined)));
    const view = open();
    expect(
      await screen.findByText("We couldn't load the privacy notice", undefined, WAIT),
    ).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fail = false;
    await view.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await editor()).value).toBe('## Mine\nMy draft.');
  });
});

/*
 * Round 4 (editors-r4-1): the same on the notice, and sooner: a trailing space or a blank line
 * already reads as the starting text, so the editor swapped to a colleague's notice mid-typing.
 */
describe('Privacy notice — typing back to the starting text while a colleague’s notice shows (editors-r4-1)', () => {
  async function typedBack(view: ReturnType<typeof open>) {
    const box = await editor();
    await view.user.type(box, ' Call us');
    publishedElsewhere('## Theirs\nTheir notice.');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    expect(await screen.findByText(STALE)).toBeVisible();
    await view.user.type(box, '{Backspace}'.repeat(7));
    return box;
  }

  it('the typed text stays (trailing space and all), and the message stays', async () => {
    const view = open();
    const box = await typedBack(view);
    expect(box).toHaveValue(`${DEFAULT_NOTICE} `);
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await view.user.type(box, 'Write to us');
    expect(box).toHaveValue(`${DEFAULT_NOTICE} Write to us`);
  });

  it('typed back, then Reload: the editor shows their notice', async () => {
    const view = open();
    const box = await typedBack(view);
    await view.user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box).toHaveValue('## Theirs\nTheir notice.');
    expect(heading()).toHaveFocus();
  });

  it('typed back, then the server changes again: it gives way to the newest notice', async () => {
    const view = open();
    const box = await typedBack(view);
    publishedElsewhere('## Newest\nNewest notice.');
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.privacy }));
    await waitFor(() => expect(box).toHaveValue('## Newest\nNewest notice.'));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
  });
});
