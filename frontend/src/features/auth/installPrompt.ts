import { useCallback, useSyncExternalStore } from 'react';

/**
 * "Install the app" on the sign-in page (EKI-style quiet footer). Chrome, Edge and Samsung
 * Internet fire `beforeinstallprompt` once the app can be installed; we keep that event and show
 * the link only then. Safari and Firefox never fire it, so they never see a link that can't work.
 *
 * The listener is added when this module is first imported. `main.tsx` imports it at start-up,
 * because the event can fire before the sign-in page's code has loaded.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function onBeforeInstallPrompt(event: Event) {
  // Keep the browser's own mini-infobar away: the footer link offers the same thing, calmly.
  event.preventDefault();
  deferred = event as BeforeInstallPromptEvent;
  notify();
}

function onInstalled() {
  deferred = null;
  notify();
}

let listening = false;

/** Start listening (idempotent). Called on import; exported for tests. */
export function listenForInstallPrompt(target: Window = window): void {
  if (listening) return;
  listening = true;
  target.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  target.addEventListener('appinstalled', onInstalled);
}

if (typeof window !== 'undefined') listenForInstallPrompt(window);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const available = () => deferred !== null;

/**
 * `install` when the browser offers installation, else null. Calling it opens the browser's own
 * install dialog; the event can only be used once, so the link goes away afterwards either way.
 */
export function useInstallPrompt(): (() => Promise<void>) | null {
  const canInstall = useSyncExternalStore(subscribe, available, () => false);
  const install = useCallback(async () => {
    const event = deferred;
    if (!event) return;
    deferred = null;
    notify();
    await event.prompt();
  }, []);
  return canInstall ? install : null;
}
