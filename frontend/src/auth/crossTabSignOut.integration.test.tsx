import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { queryKeys } from '@/lib/api/queryKeys';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createTestQueryClient } from '@/test/utils';

/*
 * F-07 (cross-browser QA, 25 Dec 2026): Sign out in one tab left another open tab showing the
 * student's pages (My bookings from cache) until one of its polls failed. On a shared computer the
 * next person saw them. The other tab now hears the sign-out (BroadcastChannel, or a `storage`
 * event where there is no BroadcastChannel), drops everything it has cached and goes to sign-in.
 *
 * The wire format is a contract between tabs, which can run different builds of the app for a
 * while after a deploy, so these tests speak it directly instead of importing it:
 * - BroadcastChannel "au-sports:session", message { type: 'signed-out', tab: <sender's id> };
 * - localStorage "au-sports:signed-out" set to a new value each time.
 */
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners('response:mocked');
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

const CHANNEL = 'au-sports:session';
const KEY = 'au-sports:signed-out';
const ENDED = 'Your session has ended. Please sign in again.';

function renderApp(path: string) {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const where = () => router.state.location.pathname + router.state.location.search;
  return { router, queryClient, where };
}

/** Another tab signs out: the server session is gone, and that tab says so. */
async function otherTabPosts(message: unknown) {
  const channel = new BroadcastChannel(CHANNEL);
  await act(async () => {
    channel.postMessage(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  channel.close();
}

/** What another tab's localStorage write looks like here. */
function otherTabStores(key: string | null, newValue: string | null) {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  });
}

const otherQueries = (queryClient: ReturnType<typeof createTestQueryClient>) =>
  queryClient
    .getQueryCache()
    .getAll()
    .filter((q) => q.queryKey[0] !== queryKeys.me[0]);

/** API answers refused for want of a session (401) since the page was on screen. */
let refused = 0;
function countRefusals() {
  refused = 0;
  server.events.removeAllListeners('response:mocked');
  server.events.on('response:mocked', ({ response }) => {
    if (response.status === 401) refused += 1;
  });
}

async function onMyBookings() {
  const app = renderApp('/my-bookings');
  await screen.findByRole('heading', { name: 'My bookings', level: 1 });
  expect(otherQueries(app.queryClient).length).toBeGreaterThan(0);
  await waitFor(() => expect(app.queryClient.isFetching()).toBe(0));
  countRefusals();
  return app;
}

async function expectSentToSignIn(app: Awaited<ReturnType<typeof onMyBookings>>) {
  // Promptly, on the signal itself: not once a poll or a tap gets a 401 (what happened before).
  await waitFor(() => expect(app.where()).toBe('/login?next=%2Fmy-bookings'), { timeout: 1500 });
  expect(refused).toBe(0);
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
    'Book a court on campus.',
  );
  expect(screen.getAllByText(ENDED)).toHaveLength(1);
  expect(app.queryClient.getQueryData(queryKeys.me)).toBeNull();
  // Nothing of the student's stays cached for the next person.
  expect(otherQueries(app.queryClient)).toEqual([]);
}

describe('F-07: Sign out in another tab', () => {
  it('BroadcastChannel: this tab drops its cache and goes to sign-in at once', async () => {
    const app = await onMyBookings();
    setPersonaId('signed_out');
    await otherTabPosts({ type: 'signed-out', tab: 'another-tab' });
    await expectSentToSignIn(app);
  });

  it('no BroadcastChannel (older browsers): the storage event does the same', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const app = await onMyBookings();
    setPersonaId('signed_out');
    otherTabStores(KEY, `${Date.now()}:another-tab`);
    await expectSentToSignIn(app);
  });

  it('both signals at once: one toast, one trip to sign-in', async () => {
    const app = await onMyBookings();
    setPersonaId('signed_out');
    otherTabStores(KEY, `${Date.now()}:another-tab`);
    await otherTabPosts({ type: 'signed-out', tab: 'another-tab' });
    await expectSentToSignIn(app);
  });

  it('Sign out here: this tab goes to sign-in without hearing its own message', async () => {
    const user = userEvent.setup();
    const app = renderApp('/profile');
    await screen.findByRole('heading', { name: 'Profile', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(app.where()).toBe('/login'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(app.where()).toBe('/login');
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it('Sign out here tells the other tabs (on the channel and in storage, for those without one)', async () => {
    const user = userEvent.setup();
    const heard: unknown[] = [];
    const listener = new BroadcastChannel(CHANNEL);
    listener.onmessage = (event: MessageEvent) => heard.push(event.data);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    try {
      renderApp('/profile');
      await screen.findByRole('heading', { name: 'Profile', level: 1 });
      await user.click(screen.getByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(heard).toHaveLength(1));
      expect(heard[0]).toMatchObject({ type: 'signed-out' });
      expect(typeof (heard[0] as { tab: unknown }).tab).toBe('string');
      expect(setItem).toHaveBeenCalledWith(KEY, expect.any(String));
    } finally {
      listener.close();
      setItem.mockRestore();
    }
  });
});

describe('F-07, break it: nothing else signs a tab out', () => {
  it.each([
    ['a sign-out with no sender', { type: 'signed-out', tab: null }],
    ['another kind of message', { type: 'signed-in', tab: 'another-tab' }],
    ['a string', 'signed-out'],
    ['null', null],
    ['a number', 42],
  ])('ignores %s on the channel', async (_, message) => {
    const app = await onMyBookings();
    await otherTabPosts(message);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(app.where()).toBe('/my-bookings');
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it.each([
    ['another tab signing in', 'au-sports:signed-in', '1'],
    ['the signed-in flag removed (a 401 in another tab)', 'au-sports:signed-in', null],
    ['the sign-out key removed', KEY, null],
    ['localStorage.clear() in another tab', null, null],
    ['an unrelated key', 'au-mock-persona', 'signed_out'],
  ])('ignores %s in storage', async (_, key, value) => {
    const app = await onMyBookings();
    otherTabStores(key, value);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(app.where()).toBe('/my-bookings');
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it('a tab already on sign-in hears it quietly, and signing in there still works', async () => {
    setPersonaId('signed_out');
    const app = renderApp('/login');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Book a court on campus.',
    );
    await otherTabPosts({ type: 'signed-out', tab: 'another-tab' });
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();

    // Signs in (the mock sign-in restores the last persona).
    setPersonaId('student_approved');
    await act(() => app.queryClient.invalidateQueries({ queryKey: queryKeys.me }));
    await waitFor(() => expect(app.where()).toBe('/book'));
    expect(await screen.findByRole('heading', { name: 'Book a court', level: 1 })).toBeVisible();
  });

  it('signed in again after another tab signed out: a late copy of the old message is ignored', async () => {
    const app = await onMyBookings();
    setPersonaId('signed_out');
    await otherTabPosts({ type: 'signed-out', tab: 'another-tab' });
    await expectSentToSignIn(app);

    // Signs in again in this tab.
    setPersonaId('student_approved');
    await act(() => app.queryClient.invalidateQueries({ queryKey: queryKeys.me }));
    await waitFor(() => expect(app.where()).toBe('/my-bookings'));
    expect(await screen.findByRole('heading', { name: 'My bookings', level: 1 })).toBeVisible();
    // Only a new sign-out (a new value) counts; the same storage value again is no event at all
    // in a browser, and the channel message was delivered once.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(app.where()).toBe('/my-bookings');
  });

  it('a BroadcastChannel that cannot be opened (blocked): storage still works', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('blocked', 'SecurityError');
        }
      },
    );
    const app = await onMyBookings();
    setPersonaId('signed_out');
    otherTabStores(KEY, `${Date.now()}:another-tab`);
    await expectSentToSignIn(app);
  });
});
