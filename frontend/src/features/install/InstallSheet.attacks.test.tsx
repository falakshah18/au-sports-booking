import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice, UA } from '@/test/device';
import {
  fakeUpdater,
  fireInstallEvent,
  INSTALL_TITLE,
  installCardSpace,
  installSheet as sheet,
  installText,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { INSTALLED_KEY, SHOWN_THIS_SESSION_KEY } from './installMemory';
import { getInstallState, requestInstallSheet } from './installPrompt';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';
import InstallSheetPanel from './InstallSheetPanel';

/*
 * Breaking the install popup on purpose (owner's rule 4): the browser misbehaving, the student
 * tapping twice, storage that will not save, hostile names and odd screens. Kept as regression
 * tests.
 */
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00+05:30') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the browser misbehaves', () => {
  beforeEach(() => stubDevice(PHONES.android));

  it('the event fires twice: still one popup, and Install uses the newest event', async () => {
    renderAt('/login');
    const first = fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const second = fireInstallEvent();
    expect(screen.getAllByRole('dialog', { name: INSTALL_TITLE })).toHaveLength(1);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Install' }));
    expect(first.prompt).not.toHaveBeenCalled();
    expect(second.prompt).toHaveBeenCalledTimes(1);
  });

  it('prompt() rejects: the popup closes quietly and nothing crashes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderAt('/login');
    fireInstallEvent({ prompt: vi.fn().mockRejectedValue(new Error('NotAllowedError')) });
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Install' }));
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(warn).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('two fast taps on Install open the browser dialog once', async () => {
    renderAt('/login');
    const { prompt } = fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    const install = within(sheet()!).getByRole('button', { name: 'Install' });
    fireEvent.click(install);
    fireEvent.click(install);
    await wait(0);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('appinstalled before the delay is up: the popup never appears', async () => {
    renderAt('/login');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS - 100);
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('a stray appinstalled with no event first does not break anything', async () => {
    renderAt('/login');
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(getInstallState().installed).toBe(true);
    expect(sheet()).not.toBeInTheDocument();
  });
});

describe('storage that will not cooperate', () => {
  beforeEach(() => stubDevice(PHONES.android));

  it('storage full: the home popup still shows only once this visit (kept in memory)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const { router } = renderAt('/book');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBeNull();
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('storage full: an install is still known for the rest of the visit', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const { router } = renderAt('/login');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Install' }));
    await wait(0);
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it.each(['localStorage', 'sessionStorage'] as const)(
    '%s itself throws (blocked cookies, private mode): the popup still works',
    async (name) => {
      const blocked = vi.spyOn(window, name, 'get').mockImplementation(() => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      });
      renderAt('/book');
      fireInstallEvent();
      await wait(INSTALL_SHEET_DELAY_MS);
      fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
      expect(sheet()).not.toBeInTheDocument();
      blocked.mockRestore(); // setup.ts clears storage after the test
    },
  );

  it.each(['true', 'yes', '9'.repeat(400), '<img src=x>'])(
    'a junk "installed" value (%s) does not silence it forever',
    async (junk) => {
      localStorage.setItem(INSTALLED_KEY, junk);
      renderAt('/login');
      fireInstallEvent();
      await wait(INSTALL_SHEET_DELAY_MS);
      expect(sheet()).toBeInTheDocument();
    },
  );

  it('a junk "shown this session" value does not use up the home popup', async () => {
    sessionStorage.setItem(SHOWN_THIS_SESSION_KEY, 'maybe');
    renderAt('/book');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('many quick page changes on the home page never show it twice', async () => {
    const { router } = renderAt('/book');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    for (let i = 0; i < 5; i += 1) {
      await act(() => router.navigate('/my-bookings'));
      await act(() => router.navigate('/book'));
      await wait(INSTALL_SHEET_DELAY_MS);
      expect(sheet()).not.toBeInTheDocument();
    }
  });
});

describe('tapping fast, turning the phone, a toast arriving', () => {
  beforeEach(() => stubDevice(PHONES.iphone));

  it('opened and closed 20 times in a row: never two cards, and the page space goes with it', async () => {
    renderAt('/login');
    for (let i = 0; i < 20; i += 1) {
      act(() => requestInstallSheet());
      await wait(0);
      expect(screen.getAllByRole('dialog', { name: INSTALL_TITLE })).toHaveLength(1);
      fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
      expect(sheet()).not.toBeInTheDocument();
      expect(installCardSpace()).toBe('');
    }
  });

  it('a double tap on the close X closes it once and breaks nothing', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    const close = within(sheet()!).getByRole('button', { name: 'Close' });
    fireEvent.click(close);
    fireEvent.click(close);
    expect(sheet()).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('turning the phone (resize events) while it shows: it stays, and keeps the space set', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    for (let i = 0; i < 5; i += 1) {
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
    expect(sheet()).toBeInTheDocument();
    expect(installCardSpace()).toMatch(/px$/);
  });

  it('a toast arriving while it shows: it steps aside and frees the page space', async () => {
    const { updater } = renderAt('/login', { updater: fakeUpdater(false) });
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installCardSpace()).not.toBe('');
    act(() => updater.set(true));
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(installCardSpace()).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    expect(installCardSpace()).not.toBe('');
  });
});

describe('odd languages and screens', () => {
  const noop = () => {};

  it('long text wraps inside the card instead of pushing the buttons off screen', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    const dialog = screen.getByRole('dialog');
    // The text column may shrink below its words' width and break a long word (a longer
    // translation, 130% text); the buttons never shrink.
    const text = dialog.querySelector('h2')!.parentElement!;
    expect(text.className).toMatch(/(^|\s)min-w-0(\s|$)/);
    expect(text.className).toMatch(/break-words/);
    expect(screen.getByRole('button', { name: 'Install' }).className).toMatch(/shrink-0/);
    expect(screen.getByRole('button', { name: 'Close' }).className).toMatch(/shrink-0/);
    // The card scrolls inside itself if it ever gets taller than the screen (200% text).
    expect(dialog.className).toMatch(/overflow-y-auto/);
    expect(dialog.className).toMatch(/max-h-\[/);
  });

  it('a narrow card (320px at 130% text, 200% text) puts Install under the text, not beside it', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    const dialog = screen.getByRole('dialog');
    // The card is a size container: below 18rem wide (rem grows with the text size) the text
    // keeps the width and Install takes a row of its own; the X stays in the top corner.
    expect(dialog.className).toMatch(/(^|\s)@container(\s|$)/);
    const install = screen.getByRole('button', { name: 'Install' });
    expect(install.className).toMatch(/(^|\s)row-start-2(\s|$)/);
    expect(install.className).toMatch(/(^|\s)col-span-2(\s|$)/);
    expect(install.className).toMatch(/@2xs:row-start-1/);
    expect(install.className).toMatch(/@2xs:col-start-2/);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.className).toMatch(/(^|\s)row-start-1(\s|$)/);
    expect(close.className).toMatch(/@2xs:col-start-3/);
    // Wide enough (every phone at normal text size): one row, text, Install, X.
    expect(install.parentElement!.className).toMatch(
      /@2xs:grid-cols-\[minmax\(0,1fr\)_auto_auto\]/,
    );
  });

  it('uses logical sides only (start/end), so a right-to-left page mirrors it', () => {
    for (const variant of ['prompt', 'ios-safari'] as const) {
      const { unmount } = render(
        <div dir="rtl">
          <InstallSheetPanel variant={variant} onInstall={noop} onClose={noop} />
        </div>,
      );
      const all = [screen.getByRole('dialog'), ...screen.getByRole('dialog').querySelectorAll('*')];
      for (const element of all) {
        expect(String(element.getAttribute('class') ?? '')).not.toMatch(
          /(^|\s)(md:|lg:)?(left|right|ml|mr|pl|pr)-/,
        );
      }
      unmount();
    }
  });

  it('respects the safe area at the bottom (the home bar) and never covers the whole screen', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    const classes = screen.getByRole('dialog').className;
    expect(classes).toMatch(/bottom-\[[^\]]*safe-area-inset-bottom/);
    expect(classes).toMatch(/max-h-\[calc\(100dvh/);
  });

  it('no app icon (owner, 22 Dec 2026): title, text and buttons only', () => {
    for (const variant of ['prompt', 'ios-safari'] as const) {
      const { unmount } = render(
        <InstallSheetPanel variant={variant} onInstall={noop} onClose={noop} />,
      );
      const dialog = screen.getByRole('dialog');
      expect(dialog.querySelector('img')).toBeNull();
      // The heading is the card's first content: no empty column where the icon was.
      const layout = dialog.firstElementChild!;
      expect(layout.firstElementChild!.firstElementChild!.tagName).toBe('H2');
      unmount();
    }
  });

  it('round like naknav.in: 28px card corners, a pill Install button, a round close X', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toMatch(/(^|\s)rounded-\[1\.75rem\](\s|$)/);
    // Every Button inside takes its corners from --radius-au: a pill.
    expect(dialog.className).toMatch(/\[--radius-au:9999px\]/);
    expect(screen.getByRole('button', { name: 'Install' }).className).toMatch(/rounded-au/);
    expect(screen.getByRole('button', { name: 'Close' }).className).toMatch(/rounded-full/);
  });

  it('the close X is a 44px tap target with a small icon', () => {
    render(<InstallSheetPanel variant="ios-safari" onInstall={noop} onClose={noop} />);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.className).toMatch(/(^|\s)size-11(\s|$)/);
    expect(close.querySelector('svg')!.getAttribute('width')).toBe('18');
  });

  it('a white card that reads on the dark sign-in photo: a border, a shadow, and a border in high contrast', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    const classes = screen.getByRole('dialog').className;
    expect(classes).toMatch(/(^|\s)bg-white(\s|$)/);
    expect(classes).toMatch(/(^|\s)border(\s|$)/);
    expect(classes).toMatch(/shadow-\[/);
    expect(classes).toMatch(/forced-colors:border-\[CanvasText\]/);
  });

  it('animates in with the shared sheet motion (switched off by prefers-reduced-motion)', () => {
    render(<InstallSheetPanel variant="prompt" onInstall={noop} onClose={noop} />);
    expect(screen.getByRole('dialog').className).toMatch(/animate-sheet-up/);
  });

  it('never says "AU" (owner, 22 Dec 2026), and every variant is at most two short lines', () => {
    for (const variant of [
      'prompt',
      'ios-safari',
      'ios-chrome',
      'ios-edge',
      'ios-open-in-safari',
      'android-open-in-browser',
      'android-firefox',
    ] as const) {
      const { container, unmount } = render(
        <InstallSheetPanel variant={variant} onInstall={noop} onClose={noop} />,
      );
      expect(container.textContent).not.toMatch(/\bAU\b/);
      const lines = installText(screen.getByRole('dialog'));
      expect(lines.length).toBeGreaterThanOrEqual(1);
      expect(lines.length).toBeLessThanOrEqual(2);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(70);
      unmount();
    }
  });

  it('in-app browsers on Android are told to open Chrome', async () => {
    stubDevice({ userAgent: UA.instagramAndroid, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)).toEqual([
      'Open this page in Chrome: tap the menu and choose Open in Chrome.',
      'Chrome then offers Install.',
    ]);
  });

  it('Firefox on Android gets its menu line', async () => {
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installText(sheet()!)).toEqual([
      'Tap the menu, then Install or Add to Home screen.',
      'Then tap Add automatically.',
    ]);
  });
});
