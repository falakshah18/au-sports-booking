import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { RedirectIfSignedIn } from '@/auth/guards';
import { signInWithGoogle } from '@/lib/api/endpoints';
import type * as Endpoints from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import {
  createTestQueryClient,
  makeMe,
  makeSession,
  renderRoutes,
  renderWithProviders,
} from '@/test/utils';
import LoginPage from './LoginPage';

vi.mock('@/lib/env', () => ({
  env: { apiBaseUrl: '/api/v1', useMocks: true, isDev: true },
}));

vi.mock('@/lib/api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof Endpoints>()),
  signInWithGoogle: vi.fn(),
}));

describe('LoginPage (S01)', () => {
  it('offers one way in and explains how it works', () => {
    renderRoutes([{ path: '/login', element: <LoginPage /> }], { initialPath: '/login' });
    expect(
      screen.getByRole('heading', { level: 1, name: 'Book a sports court in under a minute' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Continue with AU Google account' })).toBeVisible();
    expect(screen.getByText('Only @ahduni.edu.in accounts can sign in')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Sign in with your AU Google account',
      'Upload your ID card once — staff approve it',
      'Pick a court and time, tap Book',
    ]);
  });

  it('signs in (mock token) and puts the user in the session', async () => {
    const user = userEvent.setup();
    const me = makeMe();
    vi.mocked(signInWithGoogle).mockResolvedValue(me);
    const queryClient = createTestQueryClient();
    renderRoutes([{ path: '/login', element: <LoginPage /> }], {
      initialPath: '/login',
      queryClient,
    });

    await user.click(screen.getByRole('button', { name: 'Continue with AU Google account' }));

    expect(signInWithGoogle).toHaveBeenCalledWith('mock-google-id-token');
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(me);
  });
});

describe('RedirectIfSignedIn', () => {
  it('returns a signed-in user to the page that sent them to /login', async () => {
    const router = createMemoryRouter(
      [
        { element: <RedirectIfSignedIn />, children: [{ path: '/login', element: <p>Login</p> }] },
        { path: '/book', element: <p>Book page</p> },
      ],
      { initialEntries: [{ pathname: '/login', state: { from: '/book?sport=1&venue=2' } }] },
    );
    renderWithProviders(<RouterProvider router={router} />, { session: makeSession(makeMe()) });

    expect(await screen.findByText('Book page')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?sport=1&venue=2');
  });
});
