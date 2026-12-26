import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  announceSignedOut,
  onSignedOutElsewhere,
  SESSION_CHANNEL,
  SIGNED_OUT_KEY,
} from './crossTab';

/* F-07: "signed out" between this browser's tabs (crossTab.ts). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function listen() {
  const heard: unknown[] = [];
  const channel = new BroadcastChannel(SESSION_CHANNEL);
  channel.onmessage = (event: MessageEvent) => heard.push(event.data);
  return { heard, close: () => channel.close() };
}

function storageEvent(key: string | null, newValue: string | null) {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}

describe('announceSignedOut', () => {
  it('posts { type: "signed-out", tab } on the channel and writes a new value to the key', async () => {
    const other = listen();
    announceSignedOut();
    const first = localStorage.getItem(SIGNED_OUT_KEY);
    announceSignedOut();
    const second = localStorage.getItem(SIGNED_OUT_KEY);
    await tick();
    other.close();

    expect(other.heard).toHaveLength(2);
    const message = other.heard[0] as { type: unknown; tab: unknown };
    expect(Object.keys(message).sort()).toEqual(['tab', 'type']);
    expect(message.type).toBe('signed-out');
    expect(typeof message.tab).toBe('string');
    // Two sign-outs in the same millisecond are still two storage events (a new value each).
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('without BroadcastChannel: still writes the key, and never throws', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    expect(() => announceSignedOut()).not.toThrow();
    expect(localStorage.getItem(SIGNED_OUT_KEY)).toBeTruthy();
  });

  it('storage blocked (setItem throws): still posts on the channel, and never throws', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const other = listen();
    expect(() => announceSignedOut()).not.toThrow();
    await tick();
    other.close();
    expect(other.heard).toHaveLength(1);
  });

  it('a channel whose postMessage throws: still writes the key, and closes the channel', () => {
    const close = vi.fn();
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage() {
          throw new DOMException('closed', 'InvalidStateError');
        }
        close = close;
      },
    );
    expect(() => announceSignedOut()).not.toThrow();
    expect(close).toHaveBeenCalled();
    expect(localStorage.getItem(SIGNED_OUT_KEY)).toBeTruthy();
  });
});

describe('onSignedOutElsewhere', () => {
  it("hears another tab's message, never this tab's own", async () => {
    const onSignedOut = vi.fn();
    const stop = onSignedOutElsewhere(onSignedOut);
    announceSignedOut(); // this tab
    await tick();
    expect(onSignedOut).not.toHaveBeenCalled();

    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'signed-out', tab: 'another-tab' });
    await tick();
    other.close();
    stop();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no sender', { type: 'signed-out' }],
    ['a sender that is not a string', { type: 'signed-out', tab: 7 }],
    ['another type', { type: 'signed-in', tab: 'another-tab' }],
    ['an array', ['signed-out']],
    ['a string', 'signed-out'],
    ['null', null],
  ])('ignores a message with %s', async (_, message) => {
    const onSignedOut = vi.fn();
    const stop = onSignedOutElsewhere(onSignedOut);
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage(message);
    await tick();
    other.close();
    stop();
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('hears a new value of the key in storage; ignores removals, clear() and other keys', () => {
    const onSignedOut = vi.fn();
    const stop = onSignedOutElsewhere(onSignedOut);
    storageEvent(SIGNED_OUT_KEY, null);
    storageEvent(null, null);
    storageEvent('au-sports:signed-in', '1');
    storageEvent('au-sports:signed-in', null);
    expect(onSignedOut).not.toHaveBeenCalled();
    storageEvent(SIGNED_OUT_KEY, '1735000000000:another-tab:1');
    stop();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('after unsubscribing hears nothing, and its channel is closed', async () => {
    const onSignedOut = vi.fn();
    const stop = onSignedOutElsewhere(onSignedOut);
    stop();
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'signed-out', tab: 'another-tab' });
    await tick();
    other.close();
    storageEvent(SIGNED_OUT_KEY, 'x');
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('without BroadcastChannel, or with one that cannot be opened: storage still works', () => {
    for (const stub of [
      undefined,
      class {
        constructor() {
          throw new DOMException('blocked', 'SecurityError');
        }
      },
    ]) {
      vi.stubGlobal('BroadcastChannel', stub);
      const onSignedOut = vi.fn();
      const stop = onSignedOutElsewhere(onSignedOut);
      storageEvent(SIGNED_OUT_KEY, `${Date.now()}:another-tab:1`);
      stop();
      expect(onSignedOut).toHaveBeenCalledTimes(1);
    }
  });
});
