import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice, UA } from '@/test/device';
import {
  fireInstallEvent,
  INSTALL_TITLE,
  installSheet as sheet,
  installSteps,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { INSTALLED_KEY, SHOWN_THIS_SESSION_KEY } from './installMemory';
import { getInstallState } from './installPrompt';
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
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Later' }));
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
      fireEvent.click(within(sheet()!).getByRole('button', { name: 'Later' }));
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

describe('odd names, languages and screens', () => {
  const noop = () => {};

  it('a very long app name wraps instead of pushing the buttons off screen', () => {
    const name = 'Ahmedabad University '.repeat(20).trim() + 'Supercalifragilistic'.repeat(10);
    render(
      <InstallSheetPanel
        variant="prompt"
        appName={name}
        placement="top"
        onInstall={noop}
        onLater={noop}
      />,
    );
    const title = screen.getByRole('heading', { name: `Install ${name}` });
    expect(title.className).toMatch(/break-words/);
    // The card scrolls inside itself if it ever gets taller than the screen.
    expect(screen.getByRole('dialog').firstElementChild!.className).toMatch(/overflow-y-auto/);
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
  });

  it('treats a name with markup as text', () => {
    render(
      <InstallSheetPanel
        variant="prompt"
        appName={'<img src=x onerror=alert(1)>'}
        placement="top"
        onInstall={noop}
        onLater={noop}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Install <img src=x onerror=alert(1)>');
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('uses logical sides only (start/end), so a right-to-left page mirrors it', () => {
    render(
      <div dir="rtl">
        <InstallSheetPanel
          variant="ios-safari"
          placement="above-tabs"
          onInstall={noop}
          onLater={noop}
        />
      </div>,
    );
    const all = [screen.getByRole('dialog'), ...screen.getByRole('dialog').querySelectorAll('*')];
    for (const element of all) {
      expect(String(element.getAttribute('class') ?? '')).not.toMatch(
        /(^|\s)(md:|lg:)?(left|right|ml|mr|pl|pr)-/,
      );
    }
  });

  it('respects the safe areas (the notch at the top, the home bar at the bottom)', () => {
    const top = render(
      <InstallSheetPanel variant="prompt" placement="top" onInstall={noop} onLater={noop} />,
    );
    expect(screen.getByRole('dialog').className).toMatch(/safe-area-inset-top/);
    top.unmount();
    render(
      <InstallSheetPanel variant="prompt" placement="above-tabs" onInstall={noop} onLater={noop} />,
    );
    expect(screen.getByRole('dialog').className).toMatch(/safe-area-inset-bottom/);
  });

  it('no app icon (owner, 22 Dec 2026): title, text and buttons only', () => {
    for (const variant of ['prompt', 'ios-safari'] as const) {
      const { unmount } = render(
        <InstallSheetPanel variant={variant} placement="top" onInstall={noop} onLater={noop} />,
      );
      const dialog = screen.getByRole('dialog');
      expect(dialog.querySelector('img')).toBeNull();
      // The heading is the card's first content: no empty column where the icon was.
      expect(dialog.firstElementChild!.firstElementChild!.querySelector('h2')).not.toBeNull();
      unmount();
    }
  });

  it('round like naknav.in: 24px card corners, pill buttons, round step numbers', () => {
    render(
      <InstallSheetPanel variant="ios-safari" placement="top" onInstall={noop} onLater={noop} />,
    );
    const card = screen.getByRole('dialog').firstElementChild!;
    expect(card.className).toMatch(/(^|\s)rounded-3xl(\s|$)/);
    // Every Button inside takes its corners from --radius-au: a pill.
    expect(card.className).toMatch(/\[--radius-au:9999px\]/);
    expect(screen.getByRole('button', { name: 'Got it' }).className).toMatch(/rounded-au/);
    for (const badge of card.querySelectorAll('li > [aria-hidden="true"]')) {
      expect(badge.className).toMatch(/rounded-full/);
    }
  });

  it('animates in with the shared sheet motion (switched off by prefers-reduced-motion)', () => {
    render(<InstallSheetPanel variant="prompt" placement="top" onInstall={noop} onLater={noop} />);
    expect(screen.getByRole('dialog').className).toMatch(/animate-sheet-up/);
  });

  it('never says "AU" (owner, 22 Dec 2026): every variant names the University in full', () => {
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
        <InstallSheetPanel variant={variant} placement="top" onInstall={noop} onLater={noop} />,
      );
      expect(container.textContent).not.toMatch(/\bAU\b/);
      expect(container.textContent).toContain('Ahmedabad University');
      unmount();
    }
  });

  it('in-app browsers on Android are told to open Chrome', async () => {
    stubDevice({ userAgent: UA.instagramAndroid, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(installSteps(sheet()!)[0]).toMatch(/^Open this page in Chrome/);
  });

  it('Firefox on Android gets its menu steps', async () => {
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(within(sheet()!).getByText(/Add to Home screen/)).toBeInTheDocument();
  });
});
