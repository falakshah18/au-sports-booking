import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedirectIfSignedIn } from '@/auth/guards';
import { ApiError } from '@/lib/api/client';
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

const envMock = vi.hoisted(() => ({
  apiBaseUrl: '/api/v1',
  useMocks: false,
  authMocked: false,
  googleClientId: 'test-client-id.apps.googleusercontent.com',
  devLogin: false,
  isDev: true,
}));
vi.mock('@/lib/env', () => ({ env: envMock }));

vi.mock('@/lib/api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof Endpoints>()),
  signInWithGoogle: vi.fn(),
}));

// Stand-in for Google's button: "Google OK" gives a credential, "Google fails" calls onError.
// With `renderNothing` it draws nothing, like a blocked script.
const google = vi.hoisted(() => ({ renderNothing: false }));
vi.mock('@react-oauth/google', () => ({
  GoogleOAuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  GoogleLogin: ({
    onSuccess,
    onError,
  }: {
    onSuccess: (r: { credential?: string }) => void;
    onError: () => void;
  }) =>
    google.renderNothing ? null : (
      <div>
        <button onClick={() => onSuccess({ credential: 'google-id-token' })}>Google OK</button>
        <button onClick={() => onSuccess({})}>Google no credential</button>
        <button onClick={onError}>Google fails</button>
      </div>
    ),
}));

const loginRoute = [{ path: '/login', element: <LoginPage /> }];

beforeEach(() => {
  envMock.authMocked = false;
  envMock.devLogin = false;
  envMock.googleClientId = 'test-client-id.apps.googleusercontent.com';
  google.renderNothing = false;
  vi.mocked(signInWithGoogle).mockReset();
});

describe('LoginPage (S01)', () => {
  it('hides the developer sign-in unless VITE_DEV_LOGIN is on', async () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    await screen.findByRole('button', { name: 'Google OK' });
    expect(screen.queryByText('Developer sign-in')).not.toBeInTheDocument();
  });

  it('developer sign-in posts a test token', async () => {
    envMock.devLogin = true;
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockResolvedValue(makeMe());
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.type(await screen.findByLabelText(/email/i), 'a.b@ahduni.edu.in');
    await user.type(screen.getByLabelText(/full name/i), 'Asha Bose');
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    expect(signInWithGoogle).toHaveBeenCalledWith('test:a.b@ahduni.edu.in:Asha Bose');
  });

  it('developer sign-in with a non-AU email shows the DOMAIN_RESTRICTED copy', async () => {
    envMock.devLogin = true;
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockRejectedValue(
      new ApiError(403, 'DOMAIN_RESTRICTED', 'server words'),
    );
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.type(await screen.findByLabelText(/email/i), 'someone@gmail.com');
    await user.type(screen.getByLabelText(/full name/i), 'Some One');
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    expect(
      await screen.findByText('Please sign in with your @ahduni.edu.in Google account.'),
    ).toBeInTheDocument();
  });

  it('developer sign-in still shows when no Google client ID is set (local development)', async () => {
    envMock.devLogin = true;
    envMock.googleClientId = '';
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(await screen.findByRole('form', { name: 'Developer sign-in' })).toBeInTheDocument();
    expect(screen.getByText("Sign-in isn't available")).toBeInTheDocument();
  });

  it('a double-click on the developer sign-in sends one sign-in, and a retry works after an error', async () => {
    envMock.devLogin = true;
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockRejectedValueOnce(
      new ApiError(403, 'DOMAIN_RESTRICTED', 'server words'),
    );
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.type(await screen.findByLabelText(/email/i), 'a.b@ahduni.edu.in');
    await user.type(screen.getByLabelText(/full name/i), 'Asha Bose');
    const button = screen.getByRole('button', { name: 'Sign in as this user' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      await screen.findByText('Please sign in with your @ahduni.edu.in Google account.'),
    ).toBeInTheDocument();
    expect(signInWithGoogle).toHaveBeenCalledTimes(1);

    vi.mocked(signInWithGoogle).mockResolvedValueOnce(makeMe());
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalledTimes(2));
  });

  it('shows the official logo and a clean, decorative campus photo (21 Dec 2026)', () => {
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    // The official logo: the white one on the dark phone page, full colour on the light desktop
    // column. Both are named "Ahmedabad University"; CSS shows one at a time.
    const logos = screen.getAllByRole('img', { name: 'Ahmedabad University' });
    expect(logos).toHaveLength(2);
    expect(logos[0].getAttribute('src')).toMatch(/au-logo-reverse\.webp$/);
    expect(logos[0]).toHaveClass('lg:hidden');
    expect(logos[1].getAttribute('src')).toMatch(/au-logo\.webp$/);
    expect(logos[1]).toHaveClass('hidden', 'lg:block');
    for (const logo of logos) {
      expect(logo).toHaveAttribute('width');
      expect(logo).toHaveAttribute('height');
    }
    // No text wordmark, and never "AU" in what the page says.
    expect(screen.queryByText('AU Sports')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bAU\b/);

    // The University Centre photo: decorative, nothing written over it, first in line to load.
    const figure = container.querySelector('figure');
    expect(figure).toHaveAttribute('aria-hidden', 'true');
    expect(figure).toHaveTextContent('');
    const photo = figure!.querySelector('img')!;
    expect(photo).toHaveAttribute('alt', '');
    expect(photo.getAttribute('src')).toMatch(/university-centre-aerial\.webp$/);
    expect(photo).toHaveAttribute('fetchpriority', 'high');
    // Portrait phones get the smaller crop of the same photo.
    const source = figure!.querySelector('source')!;
    expect(source).toHaveAttribute('type', 'image/webp');
    expect(source.getAttribute('srcset')).toMatch(/university-centre-aerial-portrait\.webp$/);
    expect(source.getAttribute('media')).toBe('(max-width: 1023px) and (max-aspect-ratio: 4/5)');
  });

  it('says what the app is and keeps the University-only line under the Google button, with no steps', async () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Book a court on campus.');
    expect(
      screen.getByText(
        'Reserve courts and sports facilities on the Ahmedabad University campus, and invite fellow students to join you.',
      ),
    ).toBeInTheDocument();
    const google = await screen.findByRole('button', { name: 'Google OK' });
    const hint = screen.getByText('Use your official @ahduni.edu.in account.');
    expect(google.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The 01/02/03 "How it works" steps are gone.
    expect(screen.queryByRole('list', { name: 'How it works' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^0[123]/)).not.toBeInTheDocument();
    expect(screen.queryByText('Get your ID checked')).not.toBeInTheDocument();
  });

  it('ends with the official help points: Help Desk phone and Sports Office email', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const help = Object.fromEntries(
      [...document.querySelectorAll('footer dl dt')].map((dt) => [
        dt.textContent,
        dt.nextElementSibling?.textContent,
      ]),
    );
    expect(help).toEqual({
      'Help Desk': 'University Centre, 079 6191 1001',
      'Sports Office': 'sports@ahduni.edu.in',
    });
    // Tappable: the number dials from any phone (+91, no leading 0), the email opens mail.
    expect(screen.getByRole('link', { name: '079 6191 1001' })).toHaveAttribute(
      'href',
      'tel:+917961911001',
    );
    expect(screen.getByRole('link', { name: 'sports@ahduni.edu.in' })).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
  });

  it('links to Sports at Ahmedabad University in a new tab, and to the privacy notice', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const sports = screen.getByRole('link', { name: 'Sports at Ahmedabad University' });
    expect(sports.getAttribute('href')).toMatch(
      /^https:\/\/ahduni\.edu\.in\/.*sports-and-athletics\/$/,
    );
    expect(sports).toHaveAttribute('target', '_blank');
    expect(sports).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
  });

  it('ends with the year and the University, inside main so nothing is skipped', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const footer = document.querySelector('footer')!;
    expect(footer).toHaveTextContent(`© ${new Date().getFullYear()} Ahmedabad University`);
    expect(screen.getByRole('main')).toContainElement(footer);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('offers "Install the app" only once the browser says the app can be installed', async () => {
    const user = userEvent.setup();
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();

    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt,
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    // The browser's own mini-infobar is kept away; the footer link offers it instead.
    expect(event.defaultPrevented).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Install the app' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    // The event can be used once: the link goes away.
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
  });

  it('drops "Install the app" when the app gets installed another way', async () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: vi.fn(),
          userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
        }),
      );
    });
    expect(await screen.findByRole('button', { name: 'Install the app' })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
  });

  it('keeps the mock Google button on one line, as "Continue with Google (mock)"', () => {
    envMock.authMocked = true;
    renderRoutes(loginRoute, { initialPath: '/login' });
    const button = screen.getByRole('button', { name: 'Continue with Google (mock)' });
    expect(button.querySelector('.whitespace-nowrap')).toHaveTextContent(
      'Continue with Google (mock)',
    );
  });

  it('sends the Google credential as the id token and caches the returned Me', async () => {
    const user = userEvent.setup();
    const me = makeMe();
    vi.mocked(signInWithGoogle).mockResolvedValue(me);
    const queryClient = createTestQueryClient();
    renderRoutes(loginRoute, { initialPath: '/login', queryClient });

    await user.click(await screen.findByRole('button', { name: 'Google OK' }));

    expect(signInWithGoogle).toHaveBeenCalledWith('google-id-token');
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(me);
  });

  it('says to use an AU account on 403 DOMAIN_RESTRICTED', async () => {
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockRejectedValue(
      new ApiError(403, 'DOMAIN_RESTRICTED', 'server words'),
    );
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Google OK' }));
    expect(
      await screen.findByText('Please sign in with your @ahduni.edu.in Google account.'),
    ).toBeInTheDocument();
  });

  it('a 401 from POST /auth/google says the Google sign-in failed, not that a session ended', async () => {
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockRejectedValue(
      new ApiError(401, 'UNAUTHENTICATED', 'server words'),
    );
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Google OK' }));
    expect(
      await screen.findByText("Your Google sign-in didn't work. Please try again."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your session has ended/)).not.toBeInTheDocument();
  });

  it('a 503 (Google certificates unreachable) ends with the request reference', async () => {
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle).mockRejectedValue(
      new ApiError(503, 'SERVICE_UNAVAILABLE', 'x', undefined, { requestId: 'abcdef0123' }),
    );
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Google OK' }));
    expect(await screen.findByText(/Reference: abcdef01/)).toBeInTheDocument();
  });

  it('uses the shared copy for rate limits and network errors', async () => {
    const user = userEvent.setup();
    vi.mocked(signInWithGoogle)
      .mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'x'))
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'x'));
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Google OK' }));
    expect(await screen.findByText(/Too many tries/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Google OK' }));
    expect(await screen.findByText(/couldn't reach the server/)).toBeInTheDocument();
  });

  it("shows Google's own error and a missing credential as a retryable message", async () => {
    const user = userEvent.setup();
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Google fails' }));
    expect(screen.getByText("Google sign-in didn't work. Please try again.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Google no credential' }));
    expect(screen.getByText("Google sign-in didn't work. Please try again.")).toBeInTheDocument();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('puts messages in a polite live region', async () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(await screen.findByRole('status')).toHaveAttribute('aria-live', 'polite');
  });

  it("says Google couldn't load when the button is missing after 8 seconds", async () => {
    google.renderNothing = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderRoutes(loginRoute, { initialPath: '/login' });
      await screen.findByRole('status');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8100);
      });
      expect(screen.getByText(/Google sign-in couldn't load/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails gracefully with a clear message when VITE_GOOGLE_CLIENT_ID is unset', () => {
    envMock.googleClientId = '';
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.getByText(/VITE_GOOGLE_CLIENT_ID is missing/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Google OK' })).not.toBeInTheDocument();
  });

  it('offers the mock sign-in while the auth area is mocked', async () => {
    const user = userEvent.setup();
    envMock.authMocked = true;
    vi.mocked(signInWithGoogle).mockResolvedValue(makeMe());
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(screen.getByRole('button', { name: 'Continue with Google (mock)' }));
    expect(signInWithGoogle).toHaveBeenCalledWith('mock-google-id-token');
  });

  it.each([
    ['Google', false, 'Google OK'],
    ['mock', true, 'Continue with Google (mock)'],
  ])(
    'says "Signing you in…" (a real ellipsis) while the %s sign-in is in flight',
    async (_name, mocked, button) => {
      const user = userEvent.setup();
      envMock.authMocked = mocked;
      vi.mocked(signInWithGoogle).mockReturnValue(new Promise(() => {}));
      renderRoutes(loginRoute, { initialPath: '/login' });
      await user.click(await screen.findByRole('button', { name: button }));
      expect(await screen.findByRole('status')).toHaveTextContent('Signing you in…');
      expect(document.body.textContent).not.toContain('�');
    },
  );
});

describe('RedirectIfSignedIn', () => {
  afterEach(() => vi.restoreAllMocks());

  function renderAt(url: string) {
    const router = createMemoryRouter(
      [
        { element: <RedirectIfSignedIn />, children: [{ path: '/login', element: <p>Login</p> }] },
        { path: '/book', element: <p>Book page</p> },
        { path: '/admin', element: <p>Admin home</p> },
      ],
      { initialEntries: [url] },
    );
    renderWithProviders(<RouterProvider router={router} />, { session: makeSession(makeMe()) });
    return router;
  }

  it('returns a signed-in user to ?next', async () => {
    const router = renderAt('/login?next=' + encodeURIComponent('/book?sport=1&venue=2'));
    expect(await screen.findByText('Book page')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?sport=1&venue=2');
  });

  it.each(['//evil.example', 'https://evil.example'])('ignores next=%s', async (next) => {
    renderAt('/login?next=' + encodeURIComponent(next));
    expect(await screen.findByText('Book page')).toBeInTheDocument();
  });
});
