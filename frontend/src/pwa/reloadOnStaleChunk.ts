/**
 * A page left open across a release may ask for a lazy file the new deploy no longer has; Vite then
 * fires `vite:preloadError`. Reload once to pick up the new version. Never in a loop: a second
 * error within a minute is let through to the error screen.
 *
 * Not offline either: a reload cannot fetch the file then, so the error screen says "You're
 * offline" at once.
 *
 * Not while the page is being left: when a tab navigates away, the browser aborts the file loads
 * still in flight and those aborts raise the same event. Reloading then would pull the person
 * back to the page they are leaving (and cancel the navigation they asked for).
 */
const KEY = 'au-sports:stale-chunk-reload';
const MINUTE_MS = 60_000;
/** Long enough for a page that is being left to say so (`beforeunload` / `pagehide`). */
const SETTLE_MS = 150;

interface Deps {
  target: EventTarget;
  reload: () => void;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  now: () => number;
  /** Run `callback` after `ms`; `setTimeout` in the app. */
  schedule?: (callback: () => void, ms: number) => void;
  /** The device says it has no network (`navigator.onLine` false). */
  isOffline?: () => boolean;
}

export function reloadOnStaleChunk({
  target,
  reload,
  storage,
  now,
  schedule = (callback, ms) => void setTimeout(callback, ms),
  isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false,
}: Deps) {
  let leaving = false;
  const leave = () => {
    leaving = true;
  };
  target.addEventListener('beforeunload', leave);
  target.addEventListener('pagehide', leave);
  // A page restored from the back/forward cache is open again.
  target.addEventListener('pageshow', () => {
    leaving = false;
  });

  target.addEventListener('vite:preloadError', (event) => {
    if (leaving) return;
    // Offline a reload fetches nothing new: let the error reach the "You're offline" screen.
    if (isOffline()) return;
    let last = 0;
    try {
      last = Number(storage.getItem(KEY) ?? 0);
    } catch {
      // Blocked storage: reload once anyway.
    }
    if (now() - last < MINUTE_MS) return;
    // Take the error (the page is about to reload), then reload unless the page is being left.
    event.preventDefault();
    schedule(() => {
      if (leaving) return;
      try {
        storage.setItem(KEY, String(now()));
      } catch {
        // Blocked storage: nothing to remember the reload with.
      }
      reload();
    }, SETTLE_MS);
  });
}
