import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast/ToastProvider';
import { meQueryOptions } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import { hasSessionHint, SIGNED_IN_KEY } from '@/lib/api/sessionHint';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { createTestQueryClient, makeMe } from '@/test/utils';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

/*
 * Cross-browser report (23 Dec 2026): every signed-out visit to /login asked `GET /me` and got a
 * 401 (a console error, Lighthouse's only lost point, and one Cloud Run request per anonymous
 * visit). The production app now asks only when the browser holds a sign of a session: the
 * readable `csrf_token` cookie (set beside the session cookie, same lifetime) or the "signed in"
 * flag this app keeps. A real session with neither (its CSRF cookie removed by hand, before this
 * flag existed) only means signing in once more.
 */
const clearCookies = () => {
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; path=/; max-age=0`;
  }
};

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  clearCookies();
  localStorage.clear();
  setPersonaId('student_approved');
});

describe('hasSessionHint', () => {
  it('is false with no CSRF cookie and no flag', () => {
    expect(hasSessionHint()).toBe(false);
  });

  it('is true with the csrf_token cookie', () => {
    document.cookie = 'csrf_token=abc.def; path=/';
    expect(hasSessionHint()).toBe(true);
  });

  it('is true with the signed-in flag', () => {
    localStorage.setItem(SIGNED_IN_KEY, '1');
    expect(hasSessionHint()).toBe(true);
  });

  it('ignores look-alike cookies, an empty token and any other flag value', () => {
    document.cookie = 'xcsrf_token=1; path=/';
    document.cookie = 'csrf_token_old=1; path=/';
    document.cookie = 'csrf_token=; path=/';
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    expect(hasSessionHint()).toBe(false);
  });

  it('asks the server when storage cannot be read (fails open, never signs anyone out)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(hasSessionHint()).toBe(true);
  });
});

describe('GET /me in the production build', () => {
  const runMeQuery = () =>
    createTestQueryClient().fetchQuery({ ...meQueryOptions(), retry: false, staleTime: 0 });

  it('is not sent for a signed-out visitor: signed out at once, no request, no 401', async () => {
    vi.stubEnv('DEV', false);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(runMeQuery()).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('is sent when the CSRF cookie is there (a signed-in visit)', async () => {
    vi.stubEnv('DEV', false);
    document.cookie = 'csrf_token=mock-csrf; path=/';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const me = await runMeQuery();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(me).toMatchObject({ role: 'student' });
  });

  it('is sent with only the flag, so a lost CSRF cookie is still re-issued by GET /me', async () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem(SIGNED_IN_KEY, '1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await runMeQuery();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('is always sent by the dev server (mock personas switch without signing in)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await runMeQuery();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('the signed-in flag follows the session', () => {
  function Probe() {
    const { status } = useSession();
    return <p>{status}</p>;
  }

  function renderProvider(queryClient = createTestQueryClient()) {
    const router = createMemoryRouter(
      [
        {
          element: (
            <SessionProvider>
              <Outlet />
            </SessionProvider>
          ),
          children: [{ path: '/', element: <Probe /> }],
        },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return queryClient;
  }

  it('is set once the session has a user, and cleared when it ends (sign-out, 401)', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.me, makeMe());
    renderProvider(queryClient);
    expect(await screen.findByText('authenticated')).toBeInTheDocument();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe('1');

    act(() => {
      queryClient.setQueryData(queryKeys.me, null);
    });
    expect(await screen.findByText('unauthenticated')).toBeInTheDocument();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
  });

  it('survives sign-in and sign-out flapping without leaving a stale flag', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.me, null);
    renderProvider(queryClient);
    for (let i = 0; i < 5; i++) {
      act(() => {
        queryClient.setQueryData(queryKeys.me, makeMe());
      });
      act(() => {
        queryClient.setQueryData(queryKeys.me, null);
      });
    }
    expect(await screen.findByText('unauthenticated')).toBeInTheDocument();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
  });
});
