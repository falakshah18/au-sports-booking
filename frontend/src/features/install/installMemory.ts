/**
 * What the install popup remembers (owner, 22 Dec 2026: never bother people who use the installed
 * app; in the browser, ask on the sign-in page and once after sign-in).
 *
 * - "Installed" (localStorage, "1"): written when the browser reports an install (`appinstalled`,
 *   an accepted install, `getInstalledRelatedApps()`) and whenever the app runs installed (opened
 *   from the home screen). On Android the installed app shares storage with the browser, so the
 *   browser then knows too. Forgotten when the browser offers installation again, which Chrome only
 *   does once the app is gone.
 *   iOS keeps a home-screen app's storage apart from Safari's, and Safari has no API that could
 *   tell: Safari never knows the app is installed, so on an iPhone the browser keeps showing the
 *   steps on the sign-in page (and once after sign-in).
 * - "Shown this session" (sessionStorage, "1"): the popup has appeared once after sign-in in this
 *   browser session (a tab; it ends when the tab or browser closes).
 *
 * Where storage is missing, blocked or full (private mode, cookies off), both are kept in memory
 * for the visit. Only the exact value "1" counts; anything else in storage is ignored.
 */
export const INSTALLED_KEY = 'install-app-installed';
export const SHOWN_THIS_SESSION_KEY = 'install-prompt-shown-this-session';

type StorageGetter = () => Storage | null;

export interface InstallMemory {
  isInstalled: () => boolean;
  rememberInstalled: () => void;
  /** The browser offers installation again: it was uninstalled. */
  forgetInstalled: () => void;
  shownThisSession: () => boolean;
  rememberShown: () => void;
  /** Tests only: forget the in-memory fallbacks. */
  resetMemory: () => void;
}

function isSet(storage: StorageGetter, key: string): boolean {
  try {
    return storage()?.getItem(key) === '1';
  } catch {
    return false;
  }
}

function attempt(write: () => void): void {
  try {
    write();
  } catch {
    // Missing, blocked or full: the in-memory value stands for this visit.
  }
}

export function createInstallMemory({
  local,
  session,
}: {
  /** May return null or throw (Safari with storage blocked throws on `window.localStorage`). */
  local: StorageGetter;
  session: StorageGetter;
}): InstallMemory {
  // null: nothing learnt during this visit, storage decides. A value learnt now wins over storage.
  let installed: boolean | null = null;
  let shown = false;

  return {
    isInstalled: () => installed ?? isSet(local, INSTALLED_KEY),
    rememberInstalled() {
      installed = true;
      attempt(() => local()?.setItem(INSTALLED_KEY, '1'));
    },
    forgetInstalled() {
      installed = false;
      attempt(() => local()?.removeItem(INSTALLED_KEY));
    },
    shownThisSession: () => shown || isSet(session, SHOWN_THIS_SESSION_KEY),
    rememberShown() {
      shown = true;
      attempt(() => session()?.setItem(SHOWN_THIS_SESSION_KEY, '1'));
    },
    resetMemory() {
      installed = null;
      shown = false;
    },
  };
}

/** The app's one memory, on the real storage. */
export const installMemory = createInstallMemory({
  local: () => (typeof window === 'undefined' ? null : window.localStorage),
  session: () => (typeof window === 'undefined' ? null : window.sessionStorage),
});
