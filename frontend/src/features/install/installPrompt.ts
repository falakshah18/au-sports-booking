import { useEffect, useState, useSyncExternalStore } from 'react';
import { installMemory } from './installMemory';
import {
  currentInstallGuide,
  isRunningInstalled,
  offersInstallPrompt,
  type InstallGuide,
} from './platform';

/**
 * Installing the app (the "Install the app" popup and the sign-in footer link). Chrome, Edge,
 * Samsung Internet and Opera fire `beforeinstallprompt` once the app can be installed; we keep that
 * event, so one tap on Install opens the browser's own install dialog. Safari and Firefox never
 * fire it: those get written steps instead (platform.ts).
 *
 * The listeners are added when this module is first imported. `main.tsx` imports it at start-up,
 * because the event can fire before any page's code has loaded.
 *
 * Whether the app is installed (useAppInstalled) is the sum of what the platform lets us know:
 * running installed (standalone, iOS `navigator.standalone`, an Android app's referrer); an install
 * this browser reported (`appinstalled`, an accepted install) or remembered (installMemory.ts);
 * `navigator.getInstalledRelatedApps()` on Chrome and Edge (the manifest lists the app itself under
 * `related_applications`). Chrome also simply stops firing `beforeinstallprompt` once installed.
 * Safari on iOS cannot know (see installMemory.ts).
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface InstallState {
  /** The browser offers installation: Install opens its dialog. */
  canPrompt: boolean;
  /**
   * Installed, learnt during this visit: accepted, `appinstalled` (also from the browser's own
   * menu) or `getInstalledRelatedApps()`. useAppInstalled adds what is known from before.
   */
  installed: boolean;
  /** Someone asked to see the steps ("Install the app" in the sign-in footer on an iPhone). */
  requested: boolean;
  /**
   * The card's own code (a file loaded only when the card is due) could not load: offline before
   * it was ever cached, or a deploy that no longer has the file. Shown by itself, the card is then
   * left out for the rest of this page's life, so a failed load never repeats on every visit
   * (FRONTEND-15).
   */
  cardUnavailable: boolean;
  /**
   * Which try at loading the card's code this is. "Install the app" tapped while the card is
   * unavailable starts the next one (QA 25 Dec 2026: the tap did nothing); InstallSheet loads the
   * file afresh for each, as a failed load stays failed.
   */
  cardAttempt: number;
}

const INITIAL: InstallState = {
  canPrompt: false,
  installed: false,
  requested: false,
  cardUnavailable: false,
  cardAttempt: 0,
};

let state: InstallState = INITIAL;
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<InstallState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function onBeforeInstallPrompt(event: Event) {
  // Keep the browser's own mini-infobar away: our popup and the footer link offer it, calmly.
  event.preventDefault();
  // Fired again (after a dismissal, or after an uninstall): the newest event is the one that works.
  deferred = event as BeforeInstallPromptEvent;
  // Chrome only offers installation when the app is not installed: any memory of it is stale.
  // (Never forgotten inside the installed app itself, should a browser ever fire it there.)
  if (!isRunningInstalled(window)) installMemory.forgetInstalled();
  update({ canPrompt: true, installed: false });
}

function onInstalled() {
  deferred = null;
  installMemory.rememberInstalled();
  update({ canPrompt: false, installed: true, requested: false });
}

let listening = false;

/** Start listening (idempotent). Called on import; exported for tests. */
export function listenForInstallPrompt(target: Window = window): void {
  if (listening) return;
  listening = true;
  target.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  target.addEventListener('appinstalled', onInstalled);
  void checkInstalledRelatedApps(target.navigator);
}

/**
 * Ask Chrome or Edge whether this web app is installed on the device (it then answers in a normal
 * tab too). The manifest lists the app itself under `related_applications` with `platform: webapp`.
 * Browsers without the API (Safari, Firefox) and any failure count as "not known": never throws.
 */
export async function checkInstalledRelatedApps(nav: Navigator | undefined): Promise<boolean> {
  const api = (nav as { getInstalledRelatedApps?: () => Promise<unknown> } | undefined)
    ?.getInstalledRelatedApps;
  if (typeof api !== 'function') return false;
  try {
    const apps = await api.call(nav);
    if (!Array.isArray(apps) || apps.length === 0) return false;
  } catch {
    return false;
  }
  installMemory.rememberInstalled();
  update({ installed: true, requested: false });
  return true;
}

if (typeof window !== 'undefined') listenForInstallPrompt(window);

/**
 * Open the browser's install dialog. Call it straight from the tap: browsers only show it during a
 * user gesture, so `prompt()` is called before anything is awaited. The event works once, so a
 * second tap (or a second caller) gets "unavailable". Never throws.
 */
export async function promptInstall(): Promise<InstallOutcome> {
  const event = deferred;
  if (!event) return 'unavailable';
  deferred = null;
  update({ canPrompt: false });
  try {
    await event.prompt();
    const choice = await event.userChoice;
    if (choice?.outcome !== 'accepted') return 'dismissed';
    installMemory.rememberInstalled();
    update({ installed: true, requested: false });
    return 'accepted';
  } catch (error) {
    console.warn('[install] The browser did not open its install dialog.', error);
    return 'unavailable';
  }
}

/**
 * The try (InstallState.cardAttempt) whose load of the card's code failed, recorded the moment it
 * failed (InstallSheet), with or without a card on screen to catch it. A load that fails while no
 * page shows the card (the person moved on before it settled) never reaches an error boundary, so
 * `cardUnavailable` stays false; this still makes the next "Install the app" a new try instead of
 * the dead load again (QA 25 Dec 2026, round 2). Not part of InstallState: recording it changes
 * nothing on screen, so a card on screen still catches the failure itself and says so if asked for.
 */
let failedCardAttempt: number | null = null;

/** InstallSheet: try `attempt`'s load of the card's code failed. Shows nothing by itself. */
export function noteInstallCardLoadFailed(attempt: number): void {
  failedCardAttempt = attempt;
}

/**
 * Show the install popup now (the sign-in footer's "Install the app" where steps are needed). If
 * the card's code failed to load, this tap tries once more (and InstallSheet says so if it fails).
 */
export function requestInstallSheet(): void {
  const loadFailed = state.cardUnavailable || failedCardAttempt === state.cardAttempt;
  update(
    loadFailed
      ? { requested: true, cardUnavailable: false, cardAttempt: state.cardAttempt + 1 }
      : { requested: true },
  );
}

export function clearInstallSheetRequest(): void {
  if (state.requested) update({ requested: false });
}

/** The card's code could not load (InstallState.cardUnavailable). */
export function markInstallCardUnavailable(): void {
  if (!state.cardUnavailable) update({ cardUnavailable: true });
}

export function isInstallCardUnavailable(): boolean {
  return state.cardUnavailable;
}

export function getInstallState(): InstallState {
  return state;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, getInstallState, () => INITIAL);
}

/**
 * `install` when the browser offers installation, else null. Calling it opens the browser's own
 * install dialog; the event can only be used once, so the offer goes away afterwards either way.
 */
export function useInstallPrompt(): (() => Promise<InstallOutcome>) | null {
  return useInstallState().canPrompt ? promptInstall : null;
}

/**
 * Is the app installed, as far as this browser can know? True inside the installed app (and then
 * remembered, so the browser knows on Android, where the two share storage), after an install, or
 * when Chrome or Edge report it. Re-renders when that changes.
 */
export function useAppInstalled(): boolean {
  const { installed } = useInstallState();
  const [runningInstalled] = useState(
    () => typeof window !== 'undefined' && isRunningInstalled(window),
  );
  useEffect(() => {
    if (runningInstalled) installMemory.rememberInstalled();
  }, [runningInstalled]);
  // Read on every render: `beforeinstallprompt` forgets a stale memory, then re-renders us.
  return installed || runningInstalled || installMemory.isInstalled();
}

/**
 * The written steps for this browser (iPhone, iPad, in-app browsers, Firefox on Android), or null
 * where there are none, or once the app is known to be installed.
 */
export function useInstallGuide(): InstallGuide | null {
  const [guide] = useState(() =>
    typeof window === 'undefined' ? null : currentInstallGuide(window),
  );
  return useAppInstalled() ? null : guide;
}

/**
 * May this browser still fire `beforeinstallprompt` for the app? True from the first render on
 * Chrome, Edge, Samsung Internet and Opera in a normal tab, until the app is known to be
 * installed. False where nothing will come: iPhones and iPads (written steps show at once),
 * Firefox, desktop Safari, in-app browsers and the installed app. Read once on mount: the sign-in
 * footer keeps the room for "Install the app" while this is true, so the link arriving (or going
 * after a prompt) moves nothing, and the room must not depend on a later answer.
 */
export function useInstallOfferExpected(): boolean {
  const [expected] = useState(
    () =>
      typeof window !== 'undefined' &&
      offersInstallPrompt(window) &&
      !isRunningInstalled(window) &&
      !installMemory.isInstalled(),
  );
  return expected;
}

/**
 * Tests only: the next card loads its code afresh, as on a new page (a test after one that loaded
 * it, or failed to). resetInstallPromptForTests keeps the last load, as one page keeps it.
 */
export function loadInstallCardAfreshForTests(): void {
  update({ cardUnavailable: false, cardAttempt: state.cardAttempt + 1 });
}

/** Tests only (setup.ts, after every test): forget the event, the request and what is remembered. */
export function resetInstallPromptForTests(): void {
  deferred = null;
  failedCardAttempt = null;
  // The try number carries on, so a later fresh load (loadInstallCardAfreshForTests) is a new one.
  state = { ...INITIAL, cardAttempt: state.cardAttempt };
  installMemory.resetMemory();
  for (const listener of listeners) listener();
}
