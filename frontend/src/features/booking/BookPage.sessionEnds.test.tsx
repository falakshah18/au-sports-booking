import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { queryKeys } from '@/lib/api/queryKeys';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createTestQueryClient } from '@/test/utils';
import { answerCompanions, bookButton, findSlotCell, freeCell } from './board.testUtils';

/*
 * F-01 (cross-browser QA, 25 Dec 2026): the session ends while the confirm sheet is open (the
 * cookie expires, Sign out in another tab). Tapping Book, or the 15 s poll, left a blank page in
 * Chromium and Firefox: the sheet's history entry made BookPage's blocker hold the Replace to
 * /login, the guard swapped the page for its redirect (`me` = null), and as the page unmounted the
 * sheet's entry came off with a Back that undid that redirect. Expected (what WebKit showed): the
 * toast and /login?next=%2Fbook.
 *
 * The whole app on jsdom's real history (createBrowserRouter), as "Student – approved", against
 * the MSW mock backend; /login is a lazy route not loaded yet, as in a real session.
 */
vi.setConfig({ testTimeout: 45_000 });
configure({ asyncUtilTimeout: 15_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(async () => {
  server.resetHandlers();
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

const FOUR_PM = freeCell('4:00 PM', 'Court 1');
const ENDED = 'Your session has ended. Please sign in again.';

function renderAppInBrowser(start = '/profile') {
  window.history.replaceState(null, '', start);
  const router = createBrowserRouter(routes);
  const queryClient = createTestQueryClient();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const where = () => window.location.pathname + window.location.search;
  return { user, router, queryClient, where };
}

async function openSheetOnBook(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { level: 1, name: 'Profile' });
  const tabs = await screen.findAllByRole('link', { name: 'Book' });
  await user.click(tabs[0]);
  await user.click(await findSlotCell(FOUR_PM));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, dialog, '0');
  expect((window.history.state as Record<string, unknown> | null)?.__sheet).toBeDefined();
  return dialog;
}

/** The 15 s poll of the board (and anything else on screen), as TanStack would run it. */
const poll = (queryClient: QueryClient) =>
  act(() => queryClient.invalidateQueries({ queryKey: queryKeys.slots.all }));

async function expectSignIn(where: () => string) {
  await waitFor(() => expect(where()).toBe('/login?next=%2Fbook'));
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
    'Book a court on campus.',
  );
  expect(screen.getAllByText(ENDED)).toHaveLength(1);
  // It stays there: nothing comes back to a blank /book.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(where()).toBe('/login?next=%2Fbook');
}

describe('F-01: the session ends while the confirm sheet is open', () => {
  it('tapping Book: the toast and the sign-in page (not a blank page)', async () => {
    const { user, where } = renderAppInBrowser();
    const dialog = await openSheetOnBook(user);

    setPersonaId('signed_out'); // the cookie expired: the API answers 401 to everything
    await user.click(bookButton(dialog));

    await expectSignIn(where);
  });

  it('nobody taps, the poll gets the 401: the toast and the sign-in page', async () => {
    const { user, queryClient, where } = renderAppInBrowser();
    await openSheetOnBook(user);

    setPersonaId('signed_out');
    await poll(queryClient);

    await expectSignIn(where);
  });

  it('Sign out in another tab (F-07): the toast and the sign-in page', async () => {
    const { user, where } = renderAppInBrowser();
    await openSheetOnBook(user);

    setPersonaId('signed_out');
    const otherTab = new BroadcastChannel('au-sports:session');
    await act(async () => {
      otherTab.postMessage({ type: 'signed-out', tab: 'another-tab' });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    otherTab.close();

    await expectSignIn(where);
  });

  it('leaving for sign-in is never held by the page, and no blocker is left behind', async () => {
    const { user, router, where } = renderAppInBrowser();
    const dialog = await openSheetOnBook(user);
    const states: string[] = [];
    const stop = router.subscribe((state) => {
      for (const blocker of state.blockers.values()) states.push(blocker.state);
    });

    setPersonaId('signed_out');
    await user.click(bookButton(dialog));
    await expectSignIn(where);
    stop();

    expect(states).not.toContain('blocked');
    expect(router.state.blockers.size).toBe(0);
  });

  /* Break it. */
  it('Back the moment the session ends: still the sign-in page, never a blank one', async () => {
    const { user, where } = renderAppInBrowser();
    const dialog = await openSheetOnBook(user);

    setPersonaId('signed_out');
    await user.click(bookButton(dialog));
    await act(async () => {
      await screen.findByText(ENDED);
      window.history.back();
    });

    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Book a court on campus.',
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(window.location.pathname).toBe('/login');
    expect(where().startsWith('/login')).toBe(true);
  });

  it('Back and Forward from the sign-in page afterwards land on sign-in again', async () => {
    const { user, where } = renderAppInBrowser();
    const dialog = await openSheetOnBook(user);
    setPersonaId('signed_out');
    await user.click(bookButton(dialog));
    await expectSignIn(where);

    // Forward onto the closed sheet's old entry (a guarded page, no session).
    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Book a court on campus.',
    );
    // Back to Profile, a guarded page too: sign-in, with Profile as `next`.
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Book a court on campus.',
    );
  });

  it('a signed-in student pressing Back and Forward is never sent to sign-in', async () => {
    const { user, where } = renderAppInBrowser();
    await openSheetOnBook(user);
    await act(async () => {
      window.history.back(); // closes the sheet
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(async () => {
      window.history.back(); // to Profile
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await waitFor(() => expect(where()).toBe('/profile'));
    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await waitFor(() => expect(where()).toBe('/book'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
  });
});

/*
 * The same race for the guards' other redirects: a page swapped for one with a sheet open. Here
 * the Super admin publishes new rules while the sheet is open, and the next GET /me says so.
 */
describe('a guard redirect while the confirm sheet is open', () => {
  it('new rules published: the rules page, not a blank page', async () => {
    const { user, queryClient } = renderAppInBrowser();
    await openSheetOnBook(user);

    const student = db.users.find((u) => u.id === 'u-student-approved');
    if (!student) throw new Error('seed changed');
    student.terms_version = '2026-12-14'; // an earlier version than the one published
    await act(() => queryClient.invalidateQueries({ queryKey: queryKeys.me }));

    await waitFor(() => expect(window.location.pathname).toBe('/terms'));
    // Wait for the rules page's own heading: right after the redirect the Book page's heading can
    // still be on screen and is removed a moment later (a findByRole that grabbed it failed on CI,
    // 26 Dec 2026).
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Terms and conditions' })).toBeVisible(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(window.location.pathname).toBe('/terms');
    expect(screen.getByRole('heading', { level: 1, name: 'Terms and conditions' })).toBeVisible();
  });
});
