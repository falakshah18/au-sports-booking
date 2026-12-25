import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice, UA } from '@/test/device';
import { INSTALLED_KEY } from './installMemory';
import {
  checkInstalledRelatedApps,
  clearInstallSheetRequest,
  getInstallState,
  markInstallCardUnavailable,
  noteInstallCardLoadFailed,
  promptInstall,
  requestInstallSheet,
  useAppInstalled,
  useInstallGuide,
  useInstallPrompt,
  useInstallState,
} from './installPrompt';

interface EventOptions {
  outcome?: 'accepted' | 'dismissed';
  prompt?: () => unknown;
}

/** A `beforeinstallprompt` event as Chrome, Edge and Samsung Internet send it. */
function installEvent({
  outcome = 'accepted',
  prompt = vi.fn().mockResolvedValue(undefined),
}: EventOptions = {}) {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome, platform: 'web' }),
  });
  return { event, prompt };
}

function fire(event: Event) {
  act(() => {
    window.dispatchEvent(event);
  });
}

describe('installPrompt store', () => {
  it('keeps the event and stops the browser showing its own mini-infobar', () => {
    const { event } = installEvent();
    expect(getInstallState().canPrompt).toBe(false);
    fire(event);
    expect(event.defaultPrevented).toBe(true);
    expect(getInstallState()).toMatchObject({ canPrompt: true, installed: false });
  });

  it('opens the browser dialog once and reports "accepted" as installed', async () => {
    const { event, prompt } = installEvent({ outcome: 'accepted' });
    fire(event);
    await expect(promptInstall()).resolves.toBe('accepted');
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(getInstallState()).toMatchObject({ canPrompt: false, installed: true });
  });

  it('reports "dismissed" and does not count it as installed', async () => {
    fire(installEvent({ outcome: 'dismissed' }).event);
    await expect(promptInstall()).resolves.toBe('dismissed');
    expect(getInstallState()).toMatchObject({ canPrompt: false, installed: false });
  });

  it('calls prompt() synchronously, inside the tap (browsers need the user gesture)', () => {
    const { event, prompt } = installEvent();
    fire(event);
    void promptInstall();
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('uses the newest event when the browser fires it twice', async () => {
    const first = installEvent();
    const second = installEvent();
    fire(first.event);
    fire(second.event);
    expect(second.event.defaultPrevented).toBe(true);
    await promptInstall();
    expect(first.prompt).not.toHaveBeenCalled();
    expect(second.prompt).toHaveBeenCalledTimes(1);
  });

  it('two fast taps open the dialog once: the event can only be used once', async () => {
    const { event, prompt } = installEvent();
    fire(event);
    const [a, b] = await Promise.all([promptInstall(), promptInstall()]);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect([a, b]).toEqual(['accepted', 'unavailable']);
  });

  it('says "unavailable" (and never throws) when prompt() rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const prompt = vi.fn().mockRejectedValue(new DOMException('no gesture', 'NotAllowedError'));
    fire(installEvent({ prompt }).event);
    await expect(promptInstall()).resolves.toBe('unavailable');
    expect(warn).toHaveBeenCalled();
    expect(getInstallState().canPrompt).toBe(false);
  });

  it('says "unavailable" when prompt() throws synchronously', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const prompt = vi.fn(() => {
      throw new DOMException('already called', 'InvalidStateError');
    });
    fire(installEvent({ prompt }).event);
    await expect(promptInstall()).resolves.toBe('unavailable');
  });

  it('treats a browser without userChoice as "dismissed" (nothing is assumed installed)', async () => {
    // (Built by hand: a destructuring default would put userChoice back.)
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn().mockResolvedValue(undefined),
    });
    fire(event);
    await expect(promptInstall()).resolves.toBe('dismissed');
    expect(getInstallState().installed).toBe(false);
  });

  it('says "unavailable" when there is nothing to prompt', async () => {
    await expect(promptInstall()).resolves.toBe('unavailable');
  });

  it('marks the app installed on appinstalled, from any route (the browser menu too)', () => {
    fire(installEvent().event);
    fire(new Event('appinstalled'));
    expect(getInstallState()).toMatchObject({ canPrompt: false, installed: true });
  });

  it('is offered again if the browser fires the event after an uninstall', () => {
    fire(new Event('appinstalled'));
    fire(installEvent().event);
    expect(getInstallState()).toMatchObject({ canPrompt: true, installed: false });
  });

  it('remembers an explicit "show me how" request until it is cleared', () => {
    requestInstallSheet();
    expect(getInstallState().requested).toBe(true);
    clearInstallSheetRequest();
    expect(getInstallState().requested).toBe(false);
  });

  it("a tap starts a new try at the card's code only after the current try failed", () => {
    const start = getInstallState().cardAttempt;
    requestInstallSheet();
    expect(getInstallState()).toMatchObject({ requested: true, cardAttempt: start });
    clearInstallSheetRequest();
    // Caught by the card on screen (cardUnavailable)...
    markInstallCardUnavailable();
    requestInstallSheet();
    expect(getInstallState()).toMatchObject({ cardUnavailable: false, cardAttempt: start + 1 });
    clearInstallSheetRequest();
    // ...or failed while no card was on screen (round 2, f-3): recorded, nothing else changes.
    const before = getInstallState();
    noteInstallCardLoadFailed(start + 1);
    expect(getInstallState()).toBe(before);
    requestInstallSheet();
    expect(getInstallState()).toMatchObject({ requested: true, cardAttempt: start + 2 });
    clearInstallSheetRequest();
    // A failure of an older try says nothing about the current one.
    noteInstallCardLoadFailed(start + 1);
    requestInstallSheet();
    expect(getInstallState().cardAttempt).toBe(start + 2);
  });

  it('starts fresh in every test (setup.ts resets it)', () => {
    // The card's try number carries on (a fresh load is a new try); the rest starts over.
    const { cardAttempt, ...rest } = getInstallState();
    expect(rest).toEqual({
      canPrompt: false,
      installed: false,
      requested: false,
      cardUnavailable: false,
    });
    expect(cardAttempt).toBeTypeOf('number');
  });
});

describe('useInstallPrompt / useInstallState', () => {
  it('gives an install function only while the browser offers installation', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current).toBeNull();
    fire(installEvent().event);
    expect(result.current).toBeTypeOf('function');
    await act(async () => {
      await result.current!();
    });
    expect(result.current).toBeNull();
  });

  it('re-renders on appinstalled and on a request', () => {
    const { result } = renderHook(() => useInstallState());
    act(() => requestInstallSheet());
    expect(result.current.requested).toBe(true);
    fire(new Event('appinstalled'));
    expect(result.current).toMatchObject({ canPrompt: false, installed: true, requested: false });
  });
});

describe('knowing the app is installed, so the popup never bothers its users', () => {
  it('a plain browser tab: not installed', () => {
    stubDevice(PHONES.android);
    expect(renderHook(() => useAppInstalled()).result.current).toBe(false);
  });

  it('inside the installed app (opened from the home screen): installed, and remembered', () => {
    stubDevice({ ...PHONES.android, displayMode: 'standalone' });
    expect(renderHook(() => useAppInstalled()).result.current).toBe(true);
    // On Android the installed app shares storage with Chrome: the browser now knows too.
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('in the browser after the app was opened once from the home screen: installed', () => {
    stubDevice({ userAgent: UA.androidFirefox, maxTouchPoints: 5 });
    localStorage.setItem(INSTALLED_KEY, '1');
    expect(renderHook(() => useAppInstalled()).result.current).toBe(true);
    expect(renderHook(() => useInstallGuide()).result.current).toBeNull();
  });

  it('appinstalled (from our button or the browser menu) is remembered for later visits', () => {
    fire(new Event('appinstalled'));
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('an accepted install is remembered', async () => {
    fire(installEvent({ outcome: 'accepted' }).event);
    await promptInstall();
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('a declined install is not', async () => {
    fire(installEvent({ outcome: 'dismissed' }).event);
    await promptInstall();
    expect(localStorage.getItem(INSTALLED_KEY)).toBeNull();
  });

  it('the browser offering installation again means it was uninstalled: forgotten', () => {
    localStorage.setItem(INSTALLED_KEY, '1');
    const { result } = renderHook(() => useAppInstalled());
    expect(result.current).toBe(true);
    fire(installEvent().event);
    expect(result.current).toBe(false);
    expect(localStorage.getItem(INSTALLED_KEY)).toBeNull();
  });

  it('an install offer inside the installed app (should never happen) keeps the memory', () => {
    stubDevice({ ...PHONES.android, displayMode: 'standalone' });
    const { result } = renderHook(() => useAppInstalled());
    fire(installEvent().event);
    expect(result.current).toBe(true);
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('re-renders when appinstalled arrives', () => {
    const { result } = renderHook(() => useAppInstalled());
    expect(result.current).toBe(false);
    fire(new Event('appinstalled'));
    expect(result.current).toBe(true);
  });
});

describe('getInstalledRelatedApps (Chrome and Edge: is this web app installed on the device?)', () => {
  const withRelatedApps = (impl: () => Promise<unknown>) =>
    ({ getInstalledRelatedApps: vi.fn(impl) }) as unknown as Navigator;

  it('finds the installed app: installed, remembered, and the hook re-renders', async () => {
    const { result } = renderHook(() => useAppInstalled());
    const nav = withRelatedApps(() =>
      Promise.resolve([{ platform: 'webapp', url: 'https://example.test/manifest.webmanifest' }]),
    );
    await act(async () => {
      await expect(checkInstalledRelatedApps(nav)).resolves.toBe(true);
    });
    expect(result.current).toBe(true);
    expect(getInstallState().installed).toBe(true);
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('nothing installed: stays not installed', async () => {
    await expect(
      checkInstalledRelatedApps(withRelatedApps(() => Promise.resolve([]))),
    ).resolves.toBe(false);
    expect(getInstallState().installed).toBe(false);
  });

  it('a browser without the API (Safari, Firefox): no-op', async () => {
    await expect(checkInstalledRelatedApps({} as Navigator)).resolves.toBe(false);
  });

  it('the API rejects or returns junk: never throws, assumes not installed', async () => {
    await expect(
      checkInstalledRelatedApps(withRelatedApps(() => Promise.reject(new Error('NotAllowed')))),
    ).resolves.toBe(false);
    await expect(
      checkInstalledRelatedApps(withRelatedApps(() => Promise.resolve(null))),
    ).resolves.toBe(false);
    await expect(
      checkInstalledRelatedApps(
        withRelatedApps(() => {
          throw new TypeError('Illegal invocation');
        }),
      ),
    ).resolves.toBe(false);
    expect(getInstallState().installed).toBe(false);
  });
});
