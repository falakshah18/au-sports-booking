import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedirectIfSignedIn } from '@/auth/guards';
import { ApiError } from '@/lib/api/client';
import { signInWithGoogle } from '@/lib/api/endpoints';
import type * as Endpoints from '@/lib/api/endpoints';
import { INSTALLED_KEY } from '@/features/install/installMemory';
import { getInstallState } from '@/features/install/installPrompt';
import { KEEP_CLEAR_ATTRIBUTE } from '@/features/install/keepClear';
import { queryKeys } from '@/lib/api/queryKeys';
import { PHONES, restoreDevice, stubDevice, UA } from '@/test/device';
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
    // One cell per help point (the card's third cell is the globe, which has no dt/dd): the label,
    // the detail under it, and below lg the place under that.
    const cells = [...document.querySelectorAll('footer dl > div')].filter((cell) =>
      cell.querySelector('dt'),
    );
    expect(cells).toHaveLength(2);
    expect(cells[0]).toHaveTextContent('Help Desk');
    expect(cells[0]).toHaveTextContent('079 6191 1001');
    expect(cells[0]).toHaveTextContent('University Centre');
    expect(cells[1]).toHaveTextContent('Sports Office');
    expect(cells[1]).toHaveTextContent('sports@ahduni.edu.in');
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

  it('links to Sports, Privacy, Terms and the Centre for Learning Futures', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    // Two ways to the same page: the card's globe (phones) and the text link (from lg).
    const sportsLinks = screen.getAllByRole('link', { name: 'Sports at Ahmedabad University' });
    expect(sportsLinks).toHaveLength(2);
    for (const sports of sportsLinks) {
      expect(sports.getAttribute('href')).toMatch(
        /^https:\/\/ahduni\.edu\.in\/.*sports-and-athletics\/$/,
      );
      expect(sports).toHaveAttribute('target', '_blank');
      expect(sports).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
    const clef = screen.getByRole('link', { name: 'Centre for Learning Futures' });
    expect(clef).toHaveAttribute(
      'href',
      'https://ahduni.edu.in/academics/schools-centres/centre-for-learning-futures/',
    );
    expect(clef).toHaveAttribute('target', '_blank');
    expect(clef).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('ends with the credit line inside main so nothing is skipped', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const footer = document.querySelector('footer')!;
    expect(footer).toHaveTextContent('Developed by the Centre for Learning Futures');
    expect(footer).not.toHaveTextContent(/© \d{4} Ahmedabad University/);
    expect(screen.getByRole('main')).toContainElement(footer);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('wraps the footer rows instead of squeezing them off narrow screens (24 Dec 2026)', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    // With "Install the app" showing, one nowrap row is wider than a phone (and than the 400px
    // desktop column): the row wraps — centred below lg, where the links are the page's last
    // words, and left-aligned from lg — never clipped, never floated to the right edge.
    const row = screen.getByRole('link', { name: 'Privacy' }).parentElement!.parentElement!;
    expect(row).toHaveClass('flex-wrap', 'justify-center', 'lg:justify-start');
    const group = screen.getByRole('link', { name: 'Terms' }).parentElement!;
    expect(group).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(group).not.toHaveClass('ml-auto');
    // On a phone the three links share one centred line, as the design has them: the pair keeps
    // its words together, so a line too narrow for all three wraps it whole.
    expect(group).toHaveClass('max-lg:gap-7');
    expect(group).not.toHaveClass('max-lg:justify-start');
    expect(group).not.toHaveClass('ml-auto');
    const credit = screen.getByRole('link', { name: 'Centre for Learning Futures' });
    const creditRow = credit.closest('div')!;
    // One paragraph of text (its own lines wrap by word), still a 44px row on touch screens.
    expect(creditRow).toHaveClass('pointer-coarse:min-h-11', 'justify-center', 'lg:justify-start');
    expect(credit).not.toHaveClass('ml-auto');
  });
  it('keeps the Privacy/Terms separator out of the accessible names', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.getByRole('link', { name: 'Privacy' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Privacy' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'Terms' })).toHaveLength(1);
    // The Privacy · Terms dot (from lg) is decorative; below lg the three links are separated by
    // space alone.
    const separators = screen.getAllByText('·');
    expect(separators).toHaveLength(1);
    for (const separator of separators) {
      expect(separator).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('keeps the credit to one line of words, so a wrapped line breaks only at a space', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const credit = screen
      .getByRole('link', { name: 'Centre for Learning Futures' })
      .closest('p')!;
    expect(credit.textContent).toBe('Developed by the Centre for Learning Futures');
    // One paragraph of text in the row, so it wraps by words rather than as separate blocks, and
    // nothing separates the two parts but a space (30 Dec 2026: no middot to strand at an edge).
    expect(credit.parentElement!.children).toHaveLength(1);
    expect(credit.children).toHaveLength(2);
    expect(credit.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('puts the credit on its own footer row, after the links', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const credit = screen
      .getByRole('link', { name: 'Centre for Learning Futures' })
      .closest('p')!;
    expect(credit).toHaveTextContent('Developed by the Centre for Learning Futures');
    expect(
      credit.compareDocumentPosition(screen.getByRole('link', { name: 'Terms' })) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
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

  it('keeps the place for "Install the app" from the first render on Android Chrome, so it moves nothing (28 Dec 2026 CLS)', async () => {
    stubDevice(PHONES.android);
    renderRoutes(loginRoute, { initialPath: '/login' });
    // Before the browser offers installation there is no button, only an unseen slot of the same
    // text and classes: the row has already made room for it.
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
    const slot = document.querySelector('[data-install-slot]')!;
    expect(slot).toHaveTextContent('Install the app');
    expect(slot).toHaveAttribute('aria-hidden', 'true');
    expect(slot).toHaveClass('invisible');

    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: vi.fn().mockResolvedValue(undefined),
          userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
        }),
      );
    });
    // The real button takes the slot (no second copy) and keeps it after use, so the footer's
    // height is the same before, during and after the offer.
    const button = await screen.findByRole('button', { name: 'Install the app' });
    expect(document.querySelector('[data-install-slot]')).toBeNull();
    expect(document.querySelectorAll('footer')).toHaveLength(1);
    const linksRow = screen.getByRole('link', { name: 'Privacy' }).parentElement!.parentElement!;
    expect(linksRow.querySelectorAll(':scope > button, :scope > [data-install-slot]')).toHaveLength(
      1,
    );
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(button).not.toBeInTheDocument();
    expect(document.querySelector('[data-install-slot]')).toHaveTextContent('Install the app');
  });

  it('keeps no slot where the browser will not offer installation itself', () => {
    // Desktop Firefox: nothing to offer, so nothing is kept.
    stubDevice(PHONES.desktopFirefox);
    const firefox = renderRoutes(loginRoute, { initialPath: '/login' });
    expect(document.querySelector('[data-install-slot]')).toBeNull();
    firefox.unmount();
    restoreDevice();

    // An iPhone shows the steps button from the first render instead.
    stubDevice(PHONES.iphone);
    const iphone = renderRoutes(loginRoute, { initialPath: '/login' });
    expect(document.querySelector('[data-install-slot]')).toBeNull();
    iphone.unmount();
    restoreDevice();

    // Known installed: Chrome no longer offers it, so no room is kept.
    stubDevice(PHONES.android);
    localStorage.setItem(INSTALLED_KEY, '1');
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(document.querySelector('[data-install-slot]')).toBeNull();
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

  it('on an iPhone, "Install the app" opens the Add to Home Screen steps (Safari has no install API)', async () => {
    stubDevice(PHONES.iphone);
    const user = userEvent.setup();
    renderRoutes(loginRoute, { initialPath: '/login' });
    await user.click(screen.getByRole('button', { name: 'Install the app' }));
    // The popup itself (mounted by RootLayout) listens for this request.
    expect(getInstallState().requested).toBe(true);
  });

  it('offers no "Install the app" where nothing could install it, or once installed', () => {
    stubDevice(PHONES.desktopFirefox);
    const firefox = renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
    firefox.unmount();
    restoreDevice();

    stubDevice({ ...PHONES.iphone, displayMode: 'standalone' });
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
  });

  it('offers no "Install the app" in the browser once the app is known to be installed', () => {
    // Firefox on Android after the app was opened from the home screen (shared storage).
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    localStorage.setItem(INSTALLED_KEY, '1');
    renderRoutes(loginRoute, { initialPath: '/login' });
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

  /*
   * LB-1 (live cross-browser run, 25 Dec 2026): on a phone held sideways the install card covered
   * "Continue with Google". The card keeps clear of whatever the page marks as its primary action
   * (features/install/keepClear.ts): here, the slot that holds the sign-in button, whatever it
   * shows (Google's button, the mock one, "Loading Google sign-in…", or the could-not-sign-in
   * banner), and nothing else (the footer is not a primary action: the card covers it by design).
   */
  describe('marks the sign-in button as the page action the install card keeps clear of (LB-1)', () => {
    const keepClear = () => document.querySelectorAll(`[${KEEP_CLEAR_ATTRIBUTE}]`);

    it("Google's button", async () => {
      renderRoutes(loginRoute, { initialPath: '/login' });
      const button = await screen.findByRole('button', { name: 'Google OK' });
      expect(keepClear()).toHaveLength(1);
      expect(button.closest(`[${KEEP_CLEAR_ATTRIBUTE}]`)).toBe(keepClear()[0]);
    });

    it('the mock button', () => {
      envMock.authMocked = true;
      renderRoutes(loginRoute, { initialPath: '/login' });
      const button = screen.getByRole('button', { name: 'Continue with Google (mock)' });
      expect(keepClear()).toHaveLength(1);
      expect(button.closest(`[${KEEP_CLEAR_ATTRIBUTE}]`)).toBe(keepClear()[0]);
    });

    it('the banner when sign-in is not set up', () => {
      envMock.googleClientId = '';
      renderRoutes(loginRoute, { initialPath: '/login' });
      const banner = screen.getByText(/VITE_GOOGLE_CLIENT_ID is missing/);
      expect(banner.closest(`[${KEEP_CLEAR_ATTRIBUTE}]`)).toBe(keepClear()[0]);
    });

    it('not the footer, the heading or the help line', async () => {
      renderRoutes(loginRoute, { initialPath: '/login' });
      await screen.findByRole('button', { name: 'Google OK' });
      const slot = keepClear()[0];
      expect(slot.contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
      expect(slot.contains(screen.getByText(/Use your official/))).toBe(false);
      expect(slot.contains(screen.getByRole('link', { name: 'Privacy' }))).toBe(false);
      expect(slot.closest('footer')).toBeNull();
    });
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

/*
 * Five raters on the live site (22 Dec 2026): the Google button sat off the text column, white
 * text landed on the bright photo on short and landscape screens with the logo touching the
 * headline, the focus ring was 2.9:1 on the dark page, footer links were 24px tap targets, the
 * phone number broke mid-number, portrait phones downloaded both photos (WebKit), and focus fell
 * to <body> after "Install the app".
 */
describe('LoginPage layout (rater fixes)', () => {
  const blocks = (container: HTMLElement) => {
    const main = container.querySelector('main')!;
    const logo = main.querySelector('img[alt="Ahmedabad University"]')!.parentElement!;
    const text = screen.getByRole('heading', { level: 1 }).parentElement!;
    const footer = main.querySelector('footer')!;
    return { main, logo, text, footer, scrim: text.parentElement! };
  };

  it("puts the logo, text, Google's button and footer in one column of at most 400px (Google's own cap)", () => {
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    const { logo, text, footer } = blocks(container);
    for (const block of [logo, text, footer]) {
      expect(block).toHaveClass('max-w-[400px]', 'lg:mx-0');
      expect(block.className).not.toMatch(/30rem|26rem/);
    }
  });

  it('phones narrower than 440px: the screen less 20px each side; from 440px the column is centred', () => {
    // Review of #354 (student-11): centred only from 640px (sm), so from 441 to 639px (a small
    // phone held sideways, split screen) the 400px column hugged the left with up to 220px empty
    // on the right. At exactly 440px both rules give 20px each side, so nothing jumps.
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    const { logo, text, footer } = blocks(container);
    for (const block of [logo, text, footer]) {
      expect(block).toHaveClass('mx-5', 'min-[440px]:mx-auto', 'min-[440px]:w-full');
      expect(block.className).not.toMatch(/(^|\s)sm:mx-auto(\s|$)/);
    }
  });

  it('keeps at least 24px between the logo and the headline, and a dark scrim behind the text below lg', () => {
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    const { logo, text, scrim } = blocks(container);
    expect(scrim).toContainElement(document.querySelector('footer'));
    expect(scrim).toHaveClass('mt-auto', 'pt-6', 'lg:before:hidden');
    expect(scrim.className).toMatch(/before:bg-\[linear-gradient\(180deg,rgb\(11_12_12\/0\)/);
    // The scrim reaches up behind the gap, so the logo is lifted above it.
    expect(logo).toHaveClass('relative', 'z-[1]');
    expect(text).toHaveClass('relative');
  });

  it('shrinks the headline for short screens on phones only, not on 1366x657 laptops', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const h1 = screen.getByRole('heading', { level: 1 });
    const lead = screen.getByText(/^Reserve courts and sports facilities/);
    for (const element of [h1, lead]) {
      const shortRules = element.className.split(/\s+/).filter((c) => c.includes('max-height'));
      expect(shortRules.length).toBeGreaterThan(0);
      for (const rule of shortRules) expect(rule.startsWith('max-lg:')).toBe(true);
    }
  });

  it('frames the text in a white card from lg only, above a footer pinned to the column', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const card = screen.getByRole('heading', { level: 1 }).parentElement!;
    expect(card).toHaveClass(
      'lg:my-auto',
      'lg:rounded-[16px]',
      'lg:border',
      'lg:border-line',
      'lg:bg-white',
      'lg:px-[36px]',
      'lg:shadow-[0_1px_3px_rgba(0,0,0,0.06),0_16px_40px_rgba(0,0,0,0.07)]',
    );
    // px padding and corners (not rem): at 200% text the words grow inside the card instead of
    // the padding eating the width until the headline's longest word no longer fits.
    // Short desktop windows (1024x600): the vertical padding shrinks with the height (and the
    // space above the logo, LoginPage.toastRoom.test.tsx), so the footer below still fits without
    // scrolling, "Install the app" showing too; on a tall screen it is the full 32px. Measured in
    // a browser by e2e/layout-toast-room.spec.ts ("a 1024 x 600 window").
    expect(card.className).toMatch(/lg:py-\[clamp\(20px,3\.5dvh,32px\)\]/);
    // Below lg the text sits straight on the photo's scrim: nothing of the card may leak there.
    for (const bare of ['bg-white', 'rounded-[16px]', 'border-line', 'px-[36px]']) {
      expect(card.className.split(/\s+/)).not.toContain(bare);
    }
    // The card floats in the column's free space (my-auto) and the footer comes after it, so the
    // space reads as margin above and below the card rather than a gap under the content.
    const column = card.parentElement!;
    expect(column).toHaveClass('lg:flex-1');
    expect(column.lastElementChild).toBe(document.querySelector('footer'));
  });

  it('draws a white focus ring on the dark page below lg (the blue one is 2.9:1 on #0b0c0c)', () => {
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    expect(container.firstElementChild).toHaveClass('max-lg:[&_:focus-visible]:outline-white');
  });

  it('gives each footer link a 44px tap target on touch screens, with no overlap, and keeps the number whole', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    const phone = screen.getByRole('link', { name: '079 6191 1001' });
    // Long values wrap inside the card at large text instead of being cut off by it.
    expect(phone).toHaveClass('max-lg:break-words');
    // The card's globe is a 44px box of its own; the text links get their row from the ::after.
    const [globe, sportsText] = screen.getAllByRole('link', {
      name: 'Sports at Ahmedabad University',
    });
    expect(globe).toHaveClass('size-11');
    const links = [
      phone,
      screen.getByRole('link', { name: 'sports@ahduni.edu.in' }),
      sportsText,
      screen.getByRole('link', { name: 'Privacy' }),
    ];
    for (const link of links) {
      // 20px line + 12px each side = 44px on touch; 20px + 2px each side = 24px with a mouse,
      // exactly the 24px row pitch, so neighbours never overlap.
      expect(link).toHaveClass('pointer-coarse:after:-inset-y-3', 'after:-inset-y-0.5');
    }
    // The rows' touch pitch from lg; below lg the card's own padding and the 44px icons do it.
    const rows = [...document.querySelectorAll('footer dl > div > dt')];
    for (const row of rows) expect(row).toHaveClass('lg:pointer-coarse:py-3');
    expect(document.querySelector('footer dl')).toHaveClass(
      'lg:leading-5',
      'lg:pointer-coarse:gap-y-0',
    );
  });

  // Cross-browser report (23 Dec 2026): mobile LCP 3.8 s, the photo found only after three script
  // files. index.html preloads it, one file per kind of screen, with LoginPage's own media query.
  it("is preloaded from index.html with the <source>'s media query, one photo per screen", async () => {
    // @ts-expect-error -- `node:fs` has no types in the app tsconfig
    const { readFileSync } = (await import('node:fs')) as {
      readFileSync: (path: string, encoding: 'utf8') => string;
    };
    const html = readFileSync('index.html', 'utf8');
    const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
    const media = container.querySelector('figure source')!.getAttribute('media')!;
    const preloads = [...html.matchAll(/<link\b[^>]*>/g)]
      .map(([tag]) => tag.replace(/\s+/g, ' '))
      .filter((tag) => tag.includes('as="image"'));
    const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
    expect(preloads.map((tag) => [attr(tag, 'href'), attr(tag, 'media')])).toEqual([
      ['/src/assets/sports/university-centre-aerial-portrait.webp', media],
      ['/src/assets/sports/university-centre-aerial.webp', `not all and ${media}`],
    ]);
    for (const tag of preloads) {
      expect(attr(tag, 'rel')).toBe('preload');
      expect(attr(tag, 'fetchpriority')).toBe('high');
      expect(attr(tag, 'type')).toBe('image/webp');
    }
    // The headline's font, found from the CSS otherwise.
    expect(html).toMatch(
      /rel="preload"\s+as="font"\s+type="font\/woff2"\s+crossorigin\s+href="\/node_modules\/@fontsource\/playfair-display\/files\/playfair-display-latin-700-normal\.woff2"/,
    );
  });

  it('sets the photo only once it is inside <picture>, so a portrait phone downloads one file', () => {
    const parents: Array<string | undefined> = [];
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    const spy = vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (
      this: HTMLImageElement,
      value: string,
    ) {
      if (/university-centre-aerial/.test(value)) parents.push(this.parentElement?.tagName);
      descriptor.set!.call(this, value);
    });
    const attribute = vi.spyOn(Element.prototype, 'setAttribute');
    try {
      const { container } = renderRoutes(loginRoute, { initialPath: '/login' });
      const photo = container.querySelector('figure img')!;
      expect(photo.getAttribute('src')).toMatch(/university-centre-aerial\.webp$/);
      expect(parents).toEqual(['PICTURE']);
      // React never set it as an attribute while the image was still outside <picture>.
      expect(
        attribute.mock.calls.filter(([name, value]) => name === 'src' && /aerial/.test(value)),
      ).toEqual([]);
    } finally {
      spy.mockRestore();
      attribute.mockRestore();
    }
  });

  it('only fetches the logo the screen shows (the other is display:none and lazy)', () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    for (const logo of screen.getAllByRole('img', { name: 'Ahmedabad University' })) {
      expect(logo).toHaveAttribute('loading', 'lazy');
    }
  });

  it('after "Install the app" (the browser dialog), focus moves to Privacy, not to <body>', async () => {
    const user = userEvent.setup();
    renderRoutes(loginRoute, { initialPath: '/login' });
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: vi.fn().mockResolvedValue(undefined),
          userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
        }),
      );
    });
    await user.click(await screen.findByRole('button', { name: 'Install the app' }));
    expect(screen.queryByRole('button', { name: 'Install the app' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveFocus();
  });

  it('paints the browser bar the page colour on phones and tablets, and puts it back on leaving', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#801214';
    document.head.append(meta);
    const listeners: Array<() => void> = [];
    const media = {
      matches: true,
      addEventListener: (_: string, fn: () => void) => listeners.push(fn),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );
    try {
      const { unmount } = renderRoutes(loginRoute, { initialPath: '/login' });
      expect(meta.content).toBe('#0b0c0c');
      // Rotated or resized to the desktop layout (light column): the brand colour again.
      media.matches = false;
      act(() => listeners.forEach((fn) => fn()));
      expect(meta.content).toBe('#801214');
      media.matches = true;
      act(() => listeners.forEach((fn) => fn()));
      expect(meta.content).toBe('#0b0c0c');
      unmount();
      expect(meta.content).toBe('#801214');
      expect(media.removeEventListener).toHaveBeenCalled();
    } finally {
      meta.remove();
    }
  });

  it("starts fetching Google's script with the page (preload) when a client ID is set", () => {
    renderRoutes(loginRoute, { initialPath: '/login' });
    expect(
      document.head.querySelector(
        'link[rel="preload"][as="script"][href="https://accounts.google.com/gsi/client?hl=en-IN"]',
      ),
    ).not.toBeNull();
  });

  it("clears the could-not-load notice and offers Try again, then clears it when Google's button turns up", async () => {
    google.renderNothing = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderRoutes(loginRoute, { initialPath: '/login' });
      await screen.findByText('Loading Google sign-in…');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8100);
      });
      expect(screen.getByText(/Google sign-in couldn't load/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      // A slow network: the button arrives after all.
      await act(async () => {
        document.querySelector('[data-gis-clip]')!.append(document.createElement('iframe'));
        await Promise.resolve();
      });
      expect(screen.queryByText(/Google sign-in couldn't load/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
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
