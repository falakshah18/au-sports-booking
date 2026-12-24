import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice, UA } from '@/test/device';
import {
  fakeUpdater,
  fireInstallEvent,
  installCardSpace,
  installSheet as sheet,
  installText,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { INSTALLED_KEY, SHOWN_THIS_SESSION_KEY } from './installMemory';
import { getInstallState, requestInstallSheet, resetInstallPromptForTests } from './installPrompt';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';
// Loaded up front, so the lazy panel renders as soon as it is due (no real I/O under fake timers).
import './InstallSheetPanel';

const installEvent = (outcome: 'accepted' | 'dismissed' = 'accepted') =>
  fireInstallEvent({ outcome });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00+05:30') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('install popup: Android, Chrome, Edge, Samsung Internet (beforeinstallprompt)', () => {
  beforeEach(() => stubDevice(PHONES.android));

  it('appears on the sign-in page after a short delay, not at once', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS - 1);
    expect(sheet()).not.toBeInTheDocument();
    await wait(1);
    const dialog = sheet()!;
    expect(dialog).toBeInTheDocument();
    // Small (owner, 23 Dec 2026): a short title, one line, a pill Install button and a close X.
    expect(installText(dialog)).toEqual(['Book faster from your home screen.']);
    expect(within(dialog).getByRole('button', { name: 'Install' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button')).toHaveLength(2);
    // No written steps: one tap installs.
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
  });

  it('one tap on Install opens the browser install dialog and the popup goes away', async () => {
    renderAt('/login');
    const { prompt } = installEvent('accepted');
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Install' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(getInstallState().installed).toBe(true);
    // Remembered: the next visit in this browser knows the app is installed.
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('declining in the browser dialog closes it for this page view only', async () => {
    const first = renderAt('/login');
    installEvent('dismissed');
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Install' }));
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(localStorage.getItem(INSTALLED_KEY)).toBeNull();
    first.unmount();
    // The next visit to the sign-in page: the browser offers it again, and so do we.
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('the close X hides it for this page view; the next visit to sign-in asks again', async () => {
    const first = renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
    first.unmount();

    // A reload, or coming back tomorrow: not installed yet, so the sign-in page asks again.
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('leaving the sign-in page and coming back to it asks again (a new page view)', async () => {
    const { router } = renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS - 1);
    expect(sheet()).not.toBeInTheDocument();
    await wait(1);
    expect(sheet()).toBeInTheDocument();
  });

  it('Escape closes it like the close X (nothing is stored)', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(sheet()).not.toBeInTheDocument();
    expect(localStorage.getItem(INSTALLED_KEY)).toBeNull();
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBeNull();
  });

  it('ignores an Escape that something else already handled (a menu closing)', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    escape.preventDefault();
    act(() => {
      document.body.dispatchEvent(escape);
    });
    expect(sheet()).toBeInTheDocument();
  });

  it('sits at the bottom of the screen on the sign-in page, never at the top', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const classes = sheet()!.className;
    // Fixed to the bottom edge, 12px in from the sides on phones (owner, 23 Dec 2026: like
    // naknav.in's, small and at the bottom).
    expect(classes).toMatch(/(^|\s)fixed(\s|$)/);
    expect(classes).toMatch(/(^|\s)inset-x-3(\s|$)/);
    expect(classes).toMatch(/(^|\s)bottom-\[/);
    expect(classes).not.toMatch(/(^|\s)(md:|lg:)?top-/);
    // The bottom corner from md (tablets, landscape phones, desktops).
    expect(classes).toMatch(/md:end-6/);
    expect(classes).toMatch(/lg:bottom-6/);
  });

  it.each(['/book', '/admin'])(
    'on %s it rises above the bottom tabs (the lift the toasts use)',
    async (path) => {
      renderAt(path);
      installEvent();
      await wait(INSTALL_SHEET_DELAY_MS);
      // index.css sets --toast-offset to the tab bar's height while the tabs are on the page.
      expect(sheet()!.className).toMatch(
        /(^|\s)bottom-\[calc\(var\(--toast-offset,0px\)\+0\.75rem\+env\(safe-area-inset-bottom\)\)\]/,
      );
    },
  );

  it('keeps the bottom of the page free while it shows: --install-card-space on <html>', async () => {
    const { router } = renderAt('/login');
    expect(installCardSpace()).toBe('');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    // The card's height, its gap to the bottom edge and a 12px gap above it, in pixels.
    expect(installCardSpace()).toMatch(/^\d+(\.\d+)?px$/);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(installCardSpace()).toBe('');
    // Also when it goes because the page changes.
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installCardSpace()).not.toBe('');
    await act(() => router.navigate('/admin/today'));
    expect(installCardSpace()).toBe('');
  });

  it.each(['/admin/today', '/my-bookings'])('never shows by itself on %s', async (path) => {
    renderAt(path);
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('goes away on another page (no popup over a working page)', async () => {
    const { router } = renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    await act(() => router.navigate('/admin/today'));
    expect(sheet()).not.toBeInTheDocument();
  });
});

describe('install popup after sign-in: once per browser session', () => {
  beforeEach(() => stubDevice(PHONES.android));

  it('shows once on the home page, and not again this session after closing', async () => {
    const { router } = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBe('1');
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('a reload in the same tab does not bring it back; a new session does', async () => {
    const first = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    first.unmount();

    // A page load starts with fresh modules: only sessionStorage carries over.
    resetInstallPromptForTests();
    const reload = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
    reload.unmount();

    // A new browser session (the browser reopened): fresh modules, empty sessionStorage.
    resetInstallPromptForTests();
    sessionStorage.clear();
    renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('shown but left unanswered: leaving the page uses up the one time', async () => {
    const { router } = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('left before the delay was up: not used up, it shows on the next visit home', async () => {
    const { router } = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS - 100);
    await act(() => router.navigate('/my-bookings'));
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBeNull();
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('the sign-in popup does not use up the one after sign-in', async () => {
    const { router } = renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('the sign-in page still asks every visit, even after the home one was used up', async () => {
    sessionStorage.setItem(SHOWN_THIS_SESSION_KEY, '1');
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('the student and staff homes share the one time (one browser session)', async () => {
    const { router } = renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    await act(() => router.navigate('/admin'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('never shows before the browser offers installation (it fires the event itself)', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('goes away when the app gets installed another way (browser menu)', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(sheet()).not.toBeInTheDocument();
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('is a non-blocking dialog: named, described, and it does not take focus', async () => {
    renderAt('/login');
    const before = document.activeElement;
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const dialog = sheet()!;
    expect(dialog).toHaveAttribute('aria-modal', 'false');
    expect(dialog).toHaveAccessibleDescription('Book faster from your home screen.');
    expect(document.activeElement).toBe(before);
  });

  it('puts focus back on the page when it closes with focus inside it', async () => {
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const close = within(sheet()!).getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sign in' }));
  });
});

describe('install popup: iPhone and iPad (no install API: one line of instructions)', () => {
  it('iPhone Safari: one line, Share then Add to Home Screen, and the "···" hint', async () => {
    stubDevice(PHONES.iphone);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    const dialog = sheet()!;
    // Not three numbered steps any more (owner, 23 Dec 2026: too big): one compact line.
    expect(installText(dialog)).toEqual([
      'Tap Share, then Add to Home Screen.',
      'No Share button? Tap More first.',
    ]);
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('listitem')).not.toBeInTheDocument();
    // The close X is the only control: no Install button, no "Got it".
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Close']);
    expect(dialog).toHaveAccessibleDescription(
      'Tap Share, then Add to Home Screen. No Share button? Tap More first.',
    );
  });

  it('shows the Share and Add to Home Screen icons inline, beside their names', async () => {
    stubDevice(PHONES.iphone);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    const line = within(sheet()!).getByText(/^Tap/, { selector: 'p' });
    const icons = line.querySelectorAll('svg[aria-hidden="true"]');
    expect(icons).toHaveLength(2);
    expect(icons[0].closest('strong')).toHaveTextContent('Share');
    expect(icons[1].closest('strong')).toHaveTextContent('Add to Home Screen');
  });

  it('iPadOS (desktop user agent, touch screen) gets the Safari line too', async () => {
    stubDevice({ userAgent: UA.ipadDesktopUa, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)[0]).toBe('Tap Share, then Add to Home Screen.');
  });

  it('Chrome on iPhone: Share in the address bar, no hint', async () => {
    stubDevice({ userAgent: UA.iphoneChrome, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)).toEqual([
      'Tap Share in the address bar, then Add to Home Screen.',
    ]);
  });

  it('Edge on iPhone: Share in the address bar, or under the menu', async () => {
    stubDevice({ userAgent: UA.iphoneEdge, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)).toEqual([
      'Tap Share in the address bar, then Add to Home Screen.',
      'No Share button? Tap More first.',
    ]);
  });

  it.each([
    ['Firefox on iPhone', UA.iphoneFirefox],
    ['Instagram on iPhone', UA.instagramIphone],
  ])('%s: open the page in Safari first', async (_name, userAgent) => {
    stubDevice({ userAgent, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)).toEqual([
      'Open this page in Safari, then tap Share and Add to Home Screen.',
      'In an app like Instagram, tap More and choose Open in browser.',
    ]);
  });

  it('the close X hides it for this page view; the next visit to sign-in shows it again', async () => {
    stubDevice(PHONES.iphone);
    const first = renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    first.unmount();
    // Safari cannot see the home-screen app (it keeps its own storage): it asks again.
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('opens at once when asked from the sign-in footer, even right after closing', async () => {
    stubDevice(PHONES.iphone);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    act(() => requestInstallSheet());
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    expect(getInstallState().requested).toBe(false);
  });

  it('the footer request opens it at once, without waiting for the delay', async () => {
    stubDevice(PHONES.iphone);
    renderAt('/login');
    act(() => requestInstallSheet());
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });
});

describe('install popup never bothers people using the installed app', () => {
  it.each(['/login', '/book', '/admin'])(
    'iPhone home-screen app: never on %s, not even when asked',
    async (path) => {
      stubDevice({ ...PHONES.iphone, displayMode: 'standalone' });
      renderAt(path);
      act(() => requestInstallSheet());
      await wait(INSTALL_SHEET_DELAY_MS * 3);
      expect(sheet()).not.toBeInTheDocument();
    },
  );

  it.each(['/login', '/book', '/admin'])('Android installed app: never on %s', async (path) => {
    stubDevice({ ...PHONES.android, displayMode: 'standalone' });
    renderAt(path);
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('installed, then opened in the browser (Firefox on Android): the browser stops asking', async () => {
    // Opened once from the home screen: the app and the browser share storage on Android.
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5, displayMode: 'standalone' });
    const app = renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    app.unmount();
    vi.unstubAllGlobals();

    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('remembered as installed: no popup on sign-in or at home', async () => {
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    localStorage.setItem(INSTALLED_KEY, '1');
    const { router } = renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('remembered, but the browser offers installation again (uninstalled since): it asks', async () => {
    stubDevice(PHONES.android);
    localStorage.setItem(INSTALLED_KEY, '1');
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });
});

describe('install popup: desktop browsers without the install API', () => {
  it.each([
    ['Firefox', UA.windowsFirefox],
    ['Safari on a Mac', UA.macSafari],
  ])('%s: never shows (nothing it could offer works there)', async (_name, userAgent) => {
    stubDevice({ userAgent, maxTouchPoints: 0 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('desktop Chrome with the event: the same popup, anchored to the corner from md', async () => {
    stubDevice({ userAgent: UA.windowsChrome, maxTouchPoints: 0 });
    renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()!.className).toMatch(/md:end-6/);
  });
});

describe('install popup never sits on top of another dialog or a toast', () => {
  beforeEach(() => stubDevice(PHONES.android));

  function openModal() {
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    act(() => {
      document.body.append(modal);
    });
    return () =>
      act(() => {
        modal.remove();
      });
  }

  it('waits while a modal sheet is open, then appears when it closes', async () => {
    renderAt('/book');
    installEvent();
    const close = openModal();
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(sheet()).not.toBeInTheDocument();
    close();
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('steps aside when a modal opens over it (booking a court), and comes back after', async () => {
    renderAt('/book');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const close = openModal();
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    close();
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('waits while the "new version" toast is showing, and appears once it is dismissed', async () => {
    renderAt('/login', { updater: fakeUpdater(true) });
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(screen.getByText('A new version of the app is ready.')).toBeInTheDocument();
    expect(sheet()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('steps aside when an update arrives while it is showing (the two never overlap)', async () => {
    const { updater } = renderAt('/login');
    installEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    act(() => updater.set(true));
    await wait(0);
    expect(screen.getByText('A new version of the app is ready.')).toBeInTheDocument();
    expect(sheet()).not.toBeInTheDocument();
  });
});
