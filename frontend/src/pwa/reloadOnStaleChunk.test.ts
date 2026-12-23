/**
 * A page left open across a release asks for a lazy file the new deploy no longer has. Vite then
 * fires `vite:preloadError`: reload once to get the new version, but never in a loop.
 */
import { describe, expect, it, vi } from 'vitest';
import { reloadOnStaleChunk } from './reloadOnStaleChunk';

function setup(now = 1_000_000) {
  const target = new EventTarget();
  const queue: Array<() => void> = [];
  const store = new Map<string, string>();
  const reload = vi.fn();
  let clock = now;
  reloadOnStaleChunk({
    target,
    reload,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    now: () => clock,
    schedule: (callback) => queue.push(callback),
  });
  const fire = () => {
    const event = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  /** Let the scheduled reloads run (the short wait for a page that is being left to say so). */
  const settle = () => queue.splice(0).forEach((callback) => callback());
  return { fire, target, settle, reload, advance: (ms: number) => (clock += ms) };
}

describe('reloadOnStaleChunk', () => {
  it('reloads once and stops the error from reaching the screen', () => {
    const { fire, reload, settle } = setup();
    const event = fire();
    settle();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not reload again within a minute, and lets the error through then', () => {
    const { fire, reload, advance, settle } = setup();
    fire();
    settle();
    advance(30_000);
    const second = fire();
    settle();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.defaultPrevented).toBe(false);
  });

  it('may reload again after a minute (a later release)', () => {
    const { fire, reload, advance, settle } = setup();
    fire();
    settle();
    advance(61_000);
    fire();
    settle();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('still reloads once when the storage is blocked', () => {
    const target = new EventTarget();
    const reload = vi.fn();
    reloadOnStaleChunk({
      target,
      reload,
      storage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
      now: () => 1_000_000,
      schedule: (callback) => callback(),
    });
    target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['beforeunload', 'pagehide'])(
    'does not reload a page that is being left (%s): the aborted loads raise the same event',
    (leaving) => {
      const { fire, target, settle, reload } = setup();
      target.dispatchEvent(new Event(leaving));
      const event = fire();
      settle();
      expect(reload).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it('does not reload when the page starts to leave during the short wait', () => {
    const { fire, target, settle, reload } = setup();
    fire();
    target.dispatchEvent(new Event('beforeunload'));
    settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it('works again when the page comes back from the back/forward cache', () => {
    const { fire, target, settle, reload } = setup();
    target.dispatchEvent(new Event('pagehide'));
    fire();
    settle();
    expect(reload).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('pageshow'));
    fire();
    settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Offline (the installed app with no network), a reload cannot fetch anything new: the error
  // goes straight to the "You're offline" screen instead (raters, 22 Dec 2026).
  it('does not reload while the device is offline, and lets the error through', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const { fire, reload, settle } = setup();
      const event = fire();
      settle();
      expect(reload).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    } finally {
      online.mockRestore();
    }
  });

  it('back online, a stale file reloads as before (break it: offline, then online)', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const { fire, reload, settle } = setup();
      fire();
      settle();
      online.mockReturnValue(true);
      fire();
      settle();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      online.mockRestore();
    }
  });
});
