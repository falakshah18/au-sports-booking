import { describe, expect, it } from 'vitest';
import { UA } from '@/test/device';
import {
  currentInstallGuide,
  detectPlatform,
  installGuideFor,
  isRunningInstalled,
  offersInstallPrompt,
  type InstallGuide,
  type Platform,
} from './platform';

describe('detectPlatform and installGuideFor', () => {
  it.each<[keyof typeof UA, number, Platform, InstallGuide | null]>([
    // Browsers that fire `beforeinstallprompt`: no written steps, the Install button does it.
    ['androidChrome', 5, { os: 'android', browser: 'chrome' }, null],
    ['samsungInternet', 5, { os: 'android', browser: 'samsung' }, null],
    ['androidEdge', 5, { os: 'android', browser: 'edge' }, null],
    ['androidOpera', 5, { os: 'android', browser: 'opera' }, null],
    ['windowsChrome', 0, { os: 'desktop', browser: 'chrome' }, null],
    ['windowsEdge', 0, { os: 'desktop', browser: 'edge' }, null],
    // Android without the event: Firefox has its own menu item.
    ['androidFirefox', 5, { os: 'android', browser: 'firefox' }, 'android-firefox'],
    // iOS: no install API at all, so steps.
    ['iphoneSafari', 5, { os: 'ios', browser: 'safari' }, 'ios-safari'],
    ['ipadSafari', 5, { os: 'ios', browser: 'safari' }, 'ios-safari'],
    ['ipadDesktopUa', 5, { os: 'ios', browser: 'safari' }, 'ios-safari'],
    ['iphoneChrome', 5, { os: 'ios', browser: 'chrome' }, 'ios-chrome'],
    ['iphoneEdge', 5, { os: 'ios', browser: 'edge' }, 'ios-edge'],
    ['iphoneFirefox', 5, { os: 'ios', browser: 'firefox' }, 'ios-open-in-safari'],
    ['iphoneOpera', 5, { os: 'ios', browser: 'opera' }, 'ios-open-in-safari'],
    // In-app browsers cannot add anything to the home screen: open the page in a real browser.
    ['instagramIphone', 5, { os: 'ios', browser: 'in-app' }, 'ios-open-in-safari'],
    ['facebookIphone', 5, { os: 'ios', browser: 'in-app' }, 'ios-open-in-safari'],
    ['linkedinIphone', 5, { os: 'ios', browser: 'in-app' }, 'ios-open-in-safari'],
    ['googleAppIphone', 5, { os: 'ios', browser: 'in-app' }, 'ios-open-in-safari'],
    ['bareIosWebView', 5, { os: 'ios', browser: 'in-app' }, 'ios-open-in-safari'],
    ['instagramAndroid', 5, { os: 'android', browser: 'in-app' }, 'android-open-in-browser'],
    ['facebookAndroid', 5, { os: 'android', browser: 'in-app' }, 'android-open-in-browser'],
    ['whatsappAndroid', 5, { os: 'android', browser: 'in-app' }, 'android-open-in-browser'],
    // Desktop browsers without the event: nothing to offer, so nothing is shown.
    ['macSafari', 0, { os: 'desktop', browser: 'safari' }, null],
    ['windowsFirefox', 0, { os: 'desktop', browser: 'firefox' }, null],
  ])('%s (touch points %i)', (name, maxTouchPoints, platform, guide) => {
    const detected = detectPlatform({ userAgent: UA[name], maxTouchPoints });
    expect(detected).toEqual(platform);
    expect(installGuideFor(detected)).toBe(guide);
  });

  it.each<[keyof typeof UA, number, boolean]>([
    // Browsers that fire `beforeinstallprompt` themselves.
    ['androidChrome', 5, true],
    ['samsungInternet', 5, true],
    ['androidEdge', 5, true],
    ['androidOpera', 5, true],
    ['windowsChrome', 0, true],
    ['windowsEdge', 0, true],
    // No install API (iOS) or no prompt (Firefox, desktop Safari, in-app browsers).
    ['iphoneSafari', 5, false],
    ['ipadSafari', 5, false],
    ['iphoneChrome', 5, false],
    ['iphoneEdge', 5, false],
    ['iphoneOpera', 5, false],
    ['androidFirefox', 5, false],
    ['macSafari', 0, false],
    ['windowsFirefox', 0, false],
    ['instagramIphone', 5, false],
    ['instagramAndroid', 5, false],
  ])('offersInstallPrompt for %s: %s', (name, maxTouchPoints, expected) => {
    const win = {
      navigator: { userAgent: UA[name], maxTouchPoints },
    } as unknown as Window;
    expect(offersInstallPrompt(win)).toBe(expected);
  });

  it('reads a Mac with one touch point (a trackpad quirk) as a Mac, not an iPad', () => {
    expect(detectPlatform({ userAgent: UA.macSafari, maxTouchPoints: 1 })).toEqual({
      os: 'desktop',
      browser: 'safari',
    });
  });

  it('treats an empty or junk user agent as a desktop browser with nothing to offer', () => {
    for (const userAgent of ['', 'curl/8.0', '😀'.repeat(500)]) {
      const platform = detectPlatform({ userAgent, maxTouchPoints: 0 });
      expect(platform.os).toBe('desktop');
      expect(installGuideFor(platform)).toBeNull();
    }
  });
});

function fakeWindow({
  standaloneQuery = null as string | null,
  navigatorStandalone = undefined as boolean | undefined,
  referrer = '',
  matchMedia = true,
} = {}) {
  return {
    matchMedia: matchMedia
      ? (query: string) => ({ matches: query === standaloneQuery })
      : undefined,
    navigator: { standalone: navigatorStandalone, userAgent: UA.iphoneSafari, maxTouchPoints: 5 },
    document: { referrer },
  } as unknown as Window;
}

describe('isRunningInstalled', () => {
  it('is false in a normal browser tab', () => {
    expect(isRunningInstalled(fakeWindow())).toBe(false);
  });

  it.each([
    '(display-mode: standalone)',
    '(display-mode: fullscreen)',
    '(display-mode: minimal-ui)',
    '(display-mode: window-controls-overlay)',
  ])('is true when the page matches %s', (query) => {
    expect(isRunningInstalled(fakeWindow({ standaloneQuery: query }))).toBe(true);
  });

  it('is true on iOS when launched from the home screen (navigator.standalone)', () => {
    expect(isRunningInstalled(fakeWindow({ navigatorStandalone: true }))).toBe(true);
  });

  it('is true inside an Android app shell (android-app:// referrer, a TWA)', () => {
    expect(isRunningInstalled(fakeWindow({ referrer: 'android-app://in.ahduni.sports/' }))).toBe(
      true,
    );
  });

  it('copes with a browser without matchMedia', () => {
    expect(isRunningInstalled(fakeWindow({ matchMedia: false }))).toBe(false);
  });

  it('never throws, even if matchMedia does', () => {
    const win = {
      ...fakeWindow(),
      matchMedia: () => {
        throw new Error('blocked');
      },
    } as unknown as Window;
    expect(isRunningInstalled(win)).toBe(false);
  });
});

describe('currentInstallGuide', () => {
  it('gives the steps for this browser', () => {
    expect(currentInstallGuide(fakeWindow())).toBe('ios-safari');
  });

  it('gives nothing once the app runs installed', () => {
    expect(currentInstallGuide(fakeWindow({ navigatorStandalone: true }))).toBeNull();
  });
});
