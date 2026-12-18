/**
 * A page left open across a release may ask for a lazy file the new deploy no longer has; Vite then
 * fires `vite:preloadError`. Reload once to pick up the new version. Never in a loop: a second
 * error within a minute is let through to the error screen.
 */
const KEY = 'au-sports:stale-chunk-reload';
const MINUTE_MS = 60_000;

interface Deps {
  target: EventTarget;
  reload: () => void;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  now: () => number;
}

export function reloadOnStaleChunk({ target, reload, storage, now }: Deps) {
  target.addEventListener('vite:preloadError', (event) => {
    let last = 0;
    try {
      last = Number(storage.getItem(KEY) ?? 0);
    } catch {
      // Blocked storage: reload once anyway.
    }
    if (now() - last < MINUTE_MS) return;
    try {
      storage.setItem(KEY, String(now()));
    } catch {
      // Blocked storage: nothing to remember the reload with.
    }
    event.preventDefault();
    reload();
  });
}
