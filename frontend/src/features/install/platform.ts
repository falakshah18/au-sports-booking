/**
 * Which phone and browser this is, for the "Install the app" popup, and which written steps (if
 * any) add the app to the home screen there.
 *
 * Chrome, Edge, Samsung Internet and Opera fire `beforeinstallprompt`, so one Install button does
 * it and no steps are needed (`null`). iOS has no install API at all (every iOS browser is Safari
 * underneath), so iPhones and iPads get steps; in-app browsers (Instagram, Facebook, WhatsApp…)
 * cannot add anything to the home screen and are told to open a real browser. Desktop Safari and
 * Firefox have nothing that works, so they get nothing.
 *
 * Only words in the user agent are read, never version numbers: Safari on iOS 26 reports iOS 18.6.
 */
export type Os = 'ios' | 'android' | 'desktop';
export type Browser =
  'safari' | 'chrome' | 'edge' | 'firefox' | 'samsung' | 'opera' | 'in-app' | 'other';

export interface Platform {
  os: Os;
  browser: Browser;
}

/** Written steps for a browser without an install API. */
export type InstallGuide =
  | 'ios-safari'
  | 'ios-chrome'
  | 'ios-edge'
  | 'ios-open-in-safari'
  | 'android-firefox'
  | 'android-open-in-browser';

export interface DeviceInfo {
  userAgent: string;
  /** iPadOS sends a Mac user agent; a Mac has no touch screen, an iPad has 5 touch points. */
  maxTouchPoints: number;
}

// Social and messaging apps' own browsers (and Android's WebView, "; wv)"), which cannot install.
const IN_APP =
  /FBAN|FBAV|FB_IAB|FBIOS|Instagram|LinkedInApp|Snapchat|MicroMessenger|WhatsApp|Line\/|Twitter|Pinterest|GSA\/|; wv\)/;

function iosBrowser(ua: string): Browser {
  if (/CriOS\//.test(ua)) return 'chrome';
  if (/EdgiOS\//.test(ua)) return 'edge';
  if (/FxiOS\//.test(ua)) return 'firefox';
  if (/OPiOS\/|OPT\//.test(ua)) return 'opera';
  if (/Version\/[\d.]+.*Safari\//.test(ua)) return 'safari';
  // An app's own web view: no "Safari" token and no browser's name.
  if (!/Safari\//.test(ua)) return 'in-app';
  return 'other';
}

function chromiumOrOther(ua: string): Browser {
  if (/SamsungBrowser\//.test(ua)) return 'samsung';
  if (/EdgA?\//.test(ua)) return 'edge';
  if (/OPR\/|Opera/.test(ua)) return 'opera';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

export function detectPlatform({ userAgent, maxTouchPoints }: DeviceInfo): Platform {
  const ua = userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (ios) return { os: 'ios', browser: IN_APP.test(ua) ? 'in-app' : iosBrowser(ua) };
  if (/Android/.test(ua)) {
    return { os: 'android', browser: IN_APP.test(ua) ? 'in-app' : chromiumOrOther(ua) };
  }
  return { os: 'desktop', browser: chromiumOrOther(ua) };
}

/**
 * Does this browser offer installation itself (`beforeinstallprompt`)? Chrome, Edge, Samsung
 * Internet and Opera on Android and desktop; never an iOS browser (all Safari underneath, with no
 * install API), Firefox, desktop Safari or an in-app browser.
 */
export function offersInstallPrompt(win: Window): boolean {
  const { os, browser } = detectPlatform({
    userAgent: win.navigator.userAgent ?? '',
    maxTouchPoints: win.navigator.maxTouchPoints ?? 0,
  });
  return (
    os !== 'ios' &&
    (browser === 'chrome' || browser === 'edge' || browser === 'samsung' || browser === 'opera')
  );
}

/** The written steps for this platform, or null (the Install button, or nothing at all). */
export function installGuideFor({ os, browser }: Platform): InstallGuide | null {
  if (os === 'ios') {
    if (browser === 'safari') return 'ios-safari';
    if (browser === 'chrome') return 'ios-chrome';
    if (browser === 'edge') return 'ios-edge';
    return 'ios-open-in-safari';
  }
  if (os === 'android') {
    if (browser === 'in-app') return 'android-open-in-browser';
    if (browser === 'firefox') return 'android-firefox';
  }
  return null;
}

const INSTALLED_DISPLAY_MODES = [
  'standalone',
  'fullscreen',
  'minimal-ui',
  'window-controls-overlay',
];

/**
 * Is the page running as the installed app (opened from the home screen or the app list)? Then
 * nothing offers to install it again. Never throws.
 */
export function isRunningInstalled(win: Window): boolean {
  try {
    if (
      INSTALLED_DISPLAY_MODES.some((mode) => win.matchMedia?.(`(display-mode: ${mode})`).matches)
    ) {
      return true;
    }
  } catch {
    // A browser that refuses matchMedia: fall through to the other signs.
  }
  // iOS Safari's own flag for a page opened from the home screen.
  if ((win.navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  // A Trusted Web Activity (an Android app wrapping the site) opens it with this referrer.
  return (win.document?.referrer ?? '').startsWith('android-app://');
}

/** The steps for the browser this page runs in, or null (installed already, or none needed). */
export function currentInstallGuide(win: Window): InstallGuide | null {
  if (isRunningInstalled(win)) return null;
  return installGuideFor(
    detectPlatform({
      userAgent: win.navigator.userAgent ?? '',
      maxTouchPoints: win.navigator.maxTouchPoints ?? 0,
    }),
  );
}
