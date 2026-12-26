/**
 * The page side of the service worker (ADR-015). It registers `/sw.js`, notices when a newer
 * version has been installed and is waiting, and swaps to it only when the student asks, then
 * reloads once. A first visit (no worker running yet) is not an update, in every engine: WebKit
 * (Safari, every iOS browser) can report the first worker as "installed" only after it has already
 * claimed the page, so whether the page was controlled is read before `register()`, and the first
 * worker of an uncontrolled page is never offered as an update (ADR-015 addendum, 23 Dec 2026).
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
  // The first worker of a page that loaded with none running (a first visit): it is the install,
  // never an update. `firstKnown` is true once that worker is known, or from the start when a
  // worker already ran the page (then there is no first install to tell apart).
  let firstWorker: ServiceWorker | null = null;
  let firstKnown = false;

  const noteFirstWorker = (worker: ServiceWorker | null | undefined) => {
    if (firstKnown || !worker) return;
    firstWorker = worker;
    firstKnown = true;
  };

  /** A newer version: not the first install, and not the worker already running this page. */
  const isUpdate = (worker: ServiceWorker) => {
    const controller = container?.controller;
    return !!controller && controller !== worker && worker !== firstWorker;
  };

  const markReady = (worker: ServiceWorker) => {
    waiting = worker;
    if (ready) return;
    ready = true;
    listeners.forEach((listener) => listener());
  };

  const watch = (worker: ServiceWorker) => {
    noteFirstWorker(worker);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && isUpdate(worker)) markReady(worker);
    });
  };

  return {
    async start() {
      if (!container || started) return;
      started = true;
      // Read before register(): by the time WebKit reports the first worker "installed", it may
      // already control the page.
      firstKnown = !!container.controller;
      let registration: ServiceWorkerRegistration | undefined;
      try {
        registration = await container.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      } catch (error) {
        console.warn(
          '[pwa] Could not register the service worker; the app works without it.',
          error,
        );
        return;
      }
      // Browser automation that blocks workers can resolve with nothing instead of rejecting.
      if (!registration) {
        console.warn('[pwa] No service worker registration; the app works without it.');
        return;
      }
      // register() can resolve late, with the first worker already in `waiting` or `active`.
      noteFirstWorker(registration.installing ?? registration.waiting ?? registration.active);
      if (registration.waiting && isUpdate(registration.waiting)) markReady(registration.waiting);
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
      // Already active (another tab applied it): no controllerchange will come, so reload now.
      if (waiting.state === 'activating' || waiting.state === 'activated') {
        if (reloaded) return;
        reloaded = true;
        deps.reload();
        return;
      }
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
