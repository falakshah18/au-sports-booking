import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { DRAFT_PREFIX } from '@/lib/useSessionDraft';
import { mockNow } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { adminMockTerms, MOCK_TERMS, publishMockTerms, resetMockTerms } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Round 1 of the #354 review (editors-1, -2, -3, -5, -6, -7), Rules & regulations. A draft that no
 * longer changed anything (a letter typed and deleted, a blank line, a trailing space) was kept in
 * sessionStorage with no leave prompt. On the next visit it came back as "Your unsaved changes are
 * back" over a colleague's newer version, and Reload then Publish quietly put the old rules back.
 * A failed background refetch swapped the editor for "We couldn't load…", and focus fell to <body>
 * after Reload. A second Super admin is the mock API publishing in between (`publishMockTerms`).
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

const KEY = `${DRAFT_PREFIX}rules:u-sonia`;
const V1 = MOCK_TERMS.rules.join('\n');
const STALE = /Someone else published new rules since you opened this page/;
const RESTORED = 'Your unsaved changes are back';

function open(queryClient = createQueryClient()) {
  return renderApp('/admin/rules', { persona: 'super_admin', queryClient });
}
const editor = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
const publishButton = () =>
  within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' });
const discardButton = () => screen.getByRole('button', { name: 'Discard changes' });
const heading = () => screen.getByRole('heading', { level: 1, name: 'Rules & regulations' });
const setText = (box: HTMLElement, text: string) =>
  fireEvent.change(box, { target: { value: text } });

async function confirmPublish(user: ReturnType<typeof open>['user']) {
  await user.click(publishButton());
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Publish new version',
    }),
  );
}

/** Leave by the sidebar (a PUSH): it must go at once, with no "Leave without saving?". */
async function leave(router: ReturnType<typeof open>['router']) {
  await act(() => router.navigate('/admin'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
}

/** Come back to the editor later in the same tab (the cached rules are out of date by then). */
async function comeBack(view: ReturnType<typeof open>) {
  await act(() => view.queryClient.invalidateQueries({ queryKey: queryKeys.admin.terms }));
  await act(() => view.router.navigate('/admin/rules'));
  return editor();
}

describe('Rules & regulations — a draft that changes nothing is not kept', () => {
  it.each([
    ['a blank line after the last rule', `${V1}\n`],
    ['a trailing space', `${V1}  `],
    ['an empty line in the middle', V1.replace('\n', '\n\n')],
  ])('%s: no prompt on leaving, nothing kept, nothing "back" on return', async (_what, text) => {
    const view = open();
    setText(await editor(), text);
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await leave(view.router);
    const again = await comeBack(view);
    await waitFor(() => expect(again.value).toBe(V1));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a letter typed and deleted leaves nothing behind', async () => {
    const view = open();
    const box = await editor();
    await view.user.type(box, 'x{Backspace}');
    expect(box.value).toBe(V1);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a real change is kept, and putting the text back drops the kept copy', async () => {
    open();
    const box = await editor();
    setText(box, `${V1}\nBring water.`);
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({
      text: `${V1}\nBring water.`,
      base: MOCK_TERMS.version,
    });
    setText(box, `${V1}\n`);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    // The blank line just typed stays in the box: the next letter starts a new rule.
    expect(box.value).toBe(`${V1}\n`);
  });

  it('typing keeps working: Enter at the end then a new rule makes one more rule', async () => {
    const view = open();
    const box = await editor();
    await view.user.type(box, '{Enter}Bring water.');
    expect(box.value).toBe(`${V1}\nBring water.`);
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
  });
});

describe('Rules & regulations — two Super admins', () => {
  it('no-op draft, leave, a colleague publishes: the editor shows their rules and nothing can put the old ones back', async () => {
    const view = open();
    setText(await editor(), `${V1}\n`);
    await leave(view.router);
    // Ravi publishes from his own device.
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    const again = await comeBack(view);
    await waitFor(() => expect(again.value).toBe('Their rule.'));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(adminMockTerms().rules).toEqual(['Their rule.']);
  });

  it('the same after a reload of the tab (a new page, the same sessionStorage)', async () => {
    const view = open();
    setText(await editor(), `${V1} `);
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    view.unmount();
    open();
    const again = await editor();
    await waitFor(() => expect(again.value).toBe('Their rule.'));
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
  });

  it('no-op draft open while a refetch shows their version: the editor moves to it, no Reload needed', async () => {
    const view = open();
    const box = await editor();
    setText(box, `${V1}\n`);
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(box.value).toBe('Their rule.'));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('409, then the text changed back to what it was: Reload shows their rules, not mine', async () => {
    const view = open();
    const box = await editor();
    setText(box, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(view.user);
    expect(await screen.findByText(STALE)).toBeVisible();
    setText(box, V1);
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box.value).toBe('Their rule.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
  });

  it('a real draft still comes back after a colleague publishes, marked out of date until Reload', async () => {
    const view = open();
    setText(await editor(), 'My draft rule.');
    // The session ends (a 401 redirect is not held), Ravi publishes, she signs in again.
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Frules', { replace: true }));
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    view.unmount();
    open();
    const again = await editor();
    expect(again.value).toBe('My draft rule.');
    expect(screen.getByText(RESTORED)).toBeVisible();
    expect(await screen.findByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a colleague publishes exactly my text: nothing is left to publish, and their next version does not bring it back', async () => {
    const view = open();
    const box = await editor();
    setText(box, 'Same rule.');
    publishMockTerms(['Same rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(screen.getByText(/by Ravi Kumar/)).toBeVisible());
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    publishMockTerms(['Newer rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(box.value).toBe('Newer rule.'));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('Rules & regulations — a background refetch that fails', () => {
  it('keeps the editor, the edits and the leave guard, and says it could not refresh', async () => {
    const view = open();
    const box = await editor();
    setText(box, 'My draft rule.');
    server.use(http.get(api('/admin/terms'), () => HttpResponse.error()));
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.terms)?.status).toBe('error'),
      { timeout: 5_000 },
    );
    expect(screen.queryByText("We couldn't load the rules & regulations")).not.toBeInTheDocument();
    expect(box).toBeInTheDocument();
    expect(box.value).toBe('My draft rule.');
    expect(screen.getByText(/Couldn.t refresh/)).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('Reload that fails offline keeps the "someone else published" message and Publish off', async () => {
    const view = open();
    const box = await editor();
    setText(box, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(view.user);
    expect(await screen.findByText(STALE)).toBeVisible();
    server.use(http.get(api('/admin/terms'), () => HttpResponse.error()));
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(
      () => expect(view.queryClient.getQueryState(queryKeys.admin.terms)?.status).toBe('error'),
      { timeout: 5_000 },
    );
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(box.value).toBe('My draft rule.');
  });
});

describe('Rules & regulations — focus after Reload', () => {
  it('keyboard: Reload the rules moves focus to the page heading, never <body>', async () => {
    const view = open();
    const box = await editor();
    setText(box, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(view.user);
    const problem = (await screen.findByText(STALE)).closest<HTMLElement>('[tabindex="-1"]')!;
    await waitFor(() => expect(problem).toHaveFocus());
    await view.user.tab();
    expect(screen.getByRole('button', { name: 'Reload the rules' })).toHaveFocus();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('focus that moved on while reloading (typing in the editor) is left where it is', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const view = open();
    const box = await editor();
    setText(box, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(view.user);
    await screen.findByText(STALE);
    server.use(
      http.get(api('/admin/terms'), async () => {
        await gate;
        return undefined;
      }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    box.focus();
    release();
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box).toHaveFocus();
  });
});

describe('Rules & regulations — a kept draft that is not a draft', () => {
  it.each([
    ['not JSON', '{oops'],
    ['text is a number', JSON.stringify({ text: 5, base: MOCK_TERMS.version })],
    ['no base', JSON.stringify({ text: 'Mine.' })],
    ['null', 'null'],
  ])('%s: the page opens on the published rules', async (_what, raw) => {
    sessionStorage.setItem(KEY, raw);
    open();
    const box = await editor();
    expect(box.value).toBe(V1);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });
});

describe('Rules & regulations — break it', () => {
  it('a restored draft changed back, then a new edit: it is not called "back" again', async () => {
    const view = open();
    setText(await editor(), 'My draft rule.');
    await act(() => view.router.navigate('/login?next=%2Fadmin%2Frules', { replace: true }));
    view.unmount();
    open();
    const box = await editor();
    expect(screen.getByText(RESTORED)).toBeVisible();
    setText(box, V1);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
    setText(box, `${V1}\nSomething new.`);
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });

  it('the rules cannot load and a kept draft is waiting: closing the tab asks, a link does not, Try again brings it back', async () => {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ text: 'My draft rule.', base: MOCK_TERMS.version, from: MOCK_TERMS.rules }),
    );
    let fail = true;
    server.use(http.get(api('/admin/terms'), () => (fail ? HttpResponse.error() : undefined)));
    const view = open();
    const error = "We couldn't load the rules & regulations";
    expect(await screen.findByText(error, undefined, { timeout: 5_000 })).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    // The draft is still in this tab's storage, so a link away loses nothing and is not held.
    await leave(view.router);
    await act(() => view.router.navigate('/admin/rules'));
    expect(await screen.findByText(error, undefined, { timeout: 5_000 })).toBeVisible();
    fail = false;
    await view.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await editor()).value).toBe('My draft rule.');
    expect(screen.getByText(RESTORED)).toBeVisible();
  });
});

/*
 * Round 4 (editors-r4-1): once a refetch had shown a colleague's version, a keystroke that brought
 * the text back to where it started swapped the editor for their rules, mid-typing: the next
 * letters went onto the end of their last rule and the out-of-date message went. A draft set back
 * to where it started gives way only on Reload or when the server's version changes again, never
 * in the middle of typing.
 */
describe('Rules & regulations — typing back to the starting text while a colleague’s version shows (editors-r4-1)', () => {
  async function typedBack(view: ReturnType<typeof open>) {
    const box = await editor();
    await view.user.type(box, '{Enter}No food');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    expect(await screen.findByText(STALE)).toBeVisible();
    await view.user.type(box, '{Backspace}'.repeat(7));
    return box;
  }

  it('the typed text stays, the message stays, and the next letters go where the caret is', async () => {
    const view = open();
    const box = await typedBack(view);
    expect(box).toHaveValue(`${V1}\n`);
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await view.user.type(box, 'No drinks');
    expect(box).toHaveValue(`${V1}\nNo drinks`);
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('typed back, then Reload: the editor shows their rules, nothing is left to publish', async () => {
    const view = open();
    const box = await typedBack(view);
    await view.user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box).toHaveValue('Their rule.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(heading()).toHaveFocus();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
  });

  it('typed back, then the server changes again: it gives way to the newest rules', async () => {
    const view = open();
    const box = await typedBack(view);
    publishMockTerms(['Newest rule.'], 'Ravi Kumar', mockNow());
    await act(() => view.queryClient.refetchQueries({ queryKey: queryKeys.admin.terms }));
    await waitFor(() => expect(box).toHaveValue('Newest rule.'));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
  });

  it('typed back, then the page left: nothing is kept or asked about', async () => {
    const view = open();
    await typedBack(view);
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    await leave(view.router);
  });
});
