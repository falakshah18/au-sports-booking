/**
 * The page side of the service worker (ADR-015). It registers `/sw.js`, notices when a newer
 * version has been installed and is waiting, and swaps to it only when the student asks, then
 * reloads once. A first visit (no worker running yet) is not an update.
 */
export interface ServiceWorkerUpdater {
  /** Register the worker and start looking for new versions. Safe to call more than once. */
  start: () => Promise<void>;
  /** Tell the waiting version to take over; the page reloads when it has. */
  applyUpdate: () => void;
  /** For `useSyncExternalStore`: is a new version waiting? */
  getSnapshot: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

interface Deps {
  container: ServiceWorkerContainer | undefined;
  /** The same-origin `/assets/` files this page has loaded (Resource Timing). */
  loadedAssets: () => string[];
  document: Document;
  reload: () => void;
  setInterval: (callback: () => void, ms: number) => unknown;
}

/** How often an open app asks the server whether a newer version exists. */
const CHECK_EVERY_MS = 30 * 60 * 1000;

export function createServiceWorkerUpdater(deps: Deps): ServiceWorkerUpdater {
  const { container } = deps;
  const listeners = new Set<() => void>();
  let ready = false;
  let waiting: ServiceWorker | null = null;
  let started = false;
  let applying = false;
  let reloaded = false;

  const markReady = (worker: ServiceWorker) => {
    waiting = worker;
    if (ready) return;
    ready = true;
    listeners.forEach((listener) => listener());
  };

  const watch = (worker: ServiceWorker) => {
    worker.addEventListener('statechange', () => {
      // `controller` is the worker running this page now: none means this is the first install.
      if (worker.state === 'installed' && container?.controller) markReady(worker);
    });
  };

  return {
    async start() {
      if (!container || started) return;
      started = true;
      let registration: ServiceWorkerRegistration;
      try {
        registration = await container.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      } catch (error) {
        console.warn(
          '[pwa] Could not register the service worker; the app works without it.',
          error,
        );
        return;
      }
      if (registration.waiting && container.controller) markReady(registration.waiting);
      // On a first visit this page loaded its files before the worker existed: name them, so
      // the worker keeps them (from the browser cache) and the app also opens offline.
      void container.ready
        .then((ready) => ready.active?.postMessage({ type: 'KEEP', urls: deps.loadedAssets() }))
        .catch(() => undefined);
      if (registration.installing) watch(registration.installing);
      registration.addEventListener('updatefound', () => {
        if (registration.installing) watch(registration.installing);
      });

      const check = () => {
        // Offline or a flaky network is not an error here: it is tried again later.
        registration.update().catch(() => undefined);
      };
      deps.document.addEventListener('visibilitychange', () => {
        if (deps.document.visibilityState === 'visible') check();
      });
      deps.setInterval(check, CHECK_EVERY_MS);

      container.addEventListener('controllerchange', () => {
        if (!applying) {
          // The first install's claim: files may have loaded after the list above was sent and
          // before the worker took control. Name them again (the worker skips what it has).
          container.controller?.postMessage({ type: 'KEEP', urls: deps.loadedAssets() });
          return;
        }
        // Only a swap the student asked for reloads the page.
        if (reloaded) return;
        reloaded = true;
        deps.reload();
      });
    },
    applyUpdate() {
      if (!waiting) return;
      applying = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
    },
    getSnapshot: () => ready,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one updater, wired to the real browser. */
export const serviceWorkerUpdater = createServiceWorkerUpdater({
  container: typeof navigator === 'undefined' ? undefined : navigator.serviceWorker,
  loadedAssets: () =>
    performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((url) => url.startsWith(`${window.location.origin}/assets/`)),
  document,
  reload: () => window.location.reload(),
  setInterval: (callback, ms) => window.setInterval(callback, ms),
});
