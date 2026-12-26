import { act, render, screen } from '@testing-library/react';
import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionContext } from './sessionContext';
import { RequireStudent } from './guards';
import { makeSession } from '@/test/utils';

/*
 * The guards' redirect (GuardRedirect in guards.tsx) on the browser's real history, signed out,
 * with a sign-in page whose code never finishes loading, so the redirect stays on its way.
 *
 * F-01 (cross-browser QA, 25 Dec 2026): a Back that came while the redirect was on its way (an
 * open sheet's entry coming off as the page unmounted) interrupted it, and the page stayed blank
 * on the same URL: <Navigate> never goes twice. The redirect now goes again when a Back or Forward
 * lands on the page it is sending the user away from, and only then: a Back to another page (a
 * public one here) is that page's business.
 */

const routes: RouteObject[] = [
  {
    element: <RequireStudent />,
    children: [{ path: 'book', element: <p>Book page</p> }],
  },
  { path: 'privacy', element: <p>Privacy page</p> },
  // Never loads: the redirect to it stays pending, as while a real lazy page downloads.
  { path: 'login', lazy: () => new Promise<never>(() => {}) },
];

function renderSignedOut() {
  const router = createBrowserRouter(routes);
  render(
    <SessionContext value={makeSession(null)}>
      <RouterProvider router={router} />
    </SessionContext>,
  );
  return router;
}

async function back() {
  await act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    window.history.back();
    await moved;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('GuardRedirect (F-01)', () => {
  it('a Back onto the same page while the redirect is on its way: it goes again', async () => {
    // The board's entry, then a sheet's entry on the same URL (what useCloseOnBack adds).
    window.history.replaceState(null, '', '/book');
    window.history.pushState({ __sheet: 'test:1' }, '', '/book');
    const router = renderSignedOut();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(router.state.navigation.location?.pathname).toBe('/login');

    await back(); // the sheet's entry comes off: the router drops the pending redirect

    // Without a second try the router stood idle on /book with nothing on screen.
    expect(router.state.navigation.state).toBe('loading');
    expect(router.state.navigation.location?.pathname).toBe('/login');
    expect(router.state.navigation.location?.search).toBe('?next=%2Fbook');
    expect(screen.queryByText('Book page')).not.toBeInTheDocument();
  });

  it('a Back to another (public) page while it is on its way: that page, no sign-in', async () => {
    window.history.replaceState(null, '', '/privacy');
    window.history.pushState(null, '', '/book');
    const router = renderSignedOut();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(router.state.navigation.location?.pathname).toBe('/login');

    await back();

    expect(router.state.navigation.state).toBe('idle');
    expect(router.state.location.pathname).toBe('/privacy');
    expect(await screen.findByText('Privacy page')).toBeInTheDocument();
  });
});
