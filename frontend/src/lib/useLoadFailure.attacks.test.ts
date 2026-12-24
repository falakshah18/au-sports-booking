import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useLoadFailure, type LoadFailure, type RetryResult } from './useLoadFailure';

/*
 * The one keyed hook behind every "Try again" (staff pages, student pages, Super admin editors).
 * Written failing first: the rule for "still" that the three helpers it replaces each had their
 * own way, and the cases most likely to break it (a key change during a retry, a failure that came
 * from another page).
 */

/** A TanStack result, cut down to what the hook reads. */
interface Fake {
  data: unknown;
  error: unknown;
  isPlaceholderData?: boolean;
  errorUpdatedAt: number;
  refetch: () => Promise<RetryResult>;
}

const offline = new Error('offline');
const stillOffline = new Error('still offline');
const never = () => new Promise<RetryResult>(() => {});

/** A refetch that waits until the test settles it. */
function controlled() {
  const pending: ((result: RetryResult) => void)[] = [];
  const refetch = vi.fn(() => new Promise<RetryResult>((resolve) => pending.push(resolve)));
  return {
    refetch,
    settle: async (result: RetryResult) => {
      await act(async () => {
        pending.shift()?.(result);
        await Promise.resolve();
      });
    },
  };
}

const failed = (over: Partial<Fake> = {}): Fake => ({
  data: undefined,
  error: offline,
  errorUpdatedAt: 1,
  refetch: never,
  ...over,
});
/** TanStack asking again for a query with no data: pending, its error cleared, the time kept. */
const loadingAgain = (over: Partial<Fake> = {}): Fake => failed({ error: null, ...over });
/** Data on screen and a refresh that failed: the "Couldn't refresh" line. */
const refreshFailed = (over: Partial<Fake> = {}): Fake => failed({ data: ['rows'], ...over });

interface Props {
  q: Fake;
  k?: string;
}

function mount(first: Fake, key?: string) {
  return renderHook<LoadFailure, Props>(({ q, k }) => useLoadFailure(q, k), {
    initialProps: { q: first, k: key },
  });
}

function press(hook: { result: { current: LoadFailure } }) {
  let outcome!: Promise<RetryResult | null>;
  act(() => {
    outcome = hook.result.current.tryAgain();
  });
  return outcome;
}

describe('useLoadFailure: "still" means the last Try again failed, and nothing has happened since', () => {
  it('a Try again that fails says so, and counts each one in a row', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(failed({ refetch }));
    expect(hook.result.current.failedAgain).toBe(false);
    void press(hook);
    expect(hook.result.current.trying).toBe(true);
    hook.rerender({ q: loadingAgain({ refetch }) });
    expect(hook.result.current.failed).toBe(true);
    await settle({ isError: true, errorUpdatedAt: 2 });
    hook.rerender({ q: failed({ refetch, error: stillOffline, errorUpdatedAt: 2 }) });
    expect(hook.result.current.trying).toBe(false);
    expect(hook.result.current.failedAgain).toBe(true);
    expect(hook.result.current.failures).toBe(1);
    expect(hook.result.current.error).toBe(stillOffline);
    void press(hook);
    await settle({ isError: true, errorUpdatedAt: 3 });
    hook.rerender({ q: failed({ refetch, errorUpdatedAt: 3 }) });
    expect(hook.result.current.failures).toBe(2);
  });

  it('the render before the new failure reaches the page keeps "still" (no flicker, no reset)', async () => {
    // TanStack can settle refetch() before it tells the page: that render still shows the older
    // failure. It must not count as "a failure some other way".
    const { refetch, settle } = controlled();
    const hook = mount(refreshFailed({ refetch }));
    void press(hook);
    await settle({ isError: true, errorUpdatedAt: 2 });
    expect(hook.result.current.failedAgain).toBe(true);
    hook.rerender({ q: refreshFailed({ refetch, errorUpdatedAt: 2, error: stillOffline }) });
    expect(hook.result.current.failedAgain).toBe(true);
    expect(hook.result.current.failures).toBe(1);
  });

  it('a failure some other way afterwards (a poll, back to the tab) is not "still"', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(refreshFailed({ refetch }));
    void press(hook);
    await settle({ isError: true, errorUpdatedAt: 2 });
    hook.rerender({ q: refreshFailed({ refetch, errorUpdatedAt: 2 }) });
    expect(hook.result.current.failedAgain).toBe(true);
    hook.rerender({ q: refreshFailed({ refetch, errorUpdatedAt: 9, error: stillOffline }) });
    expect(hook.result.current.failedAgain).toBe(false);
    expect(hook.result.current.failures).toBe(0);
  });

  it('it comes right another way: the next failure is a new one, not "still"', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(failed({ refetch }));
    void press(hook);
    await settle({ isError: true, errorUpdatedAt: 2 });
    hook.rerender({ q: failed({ refetch, errorUpdatedAt: 2 }) });
    expect(hook.result.current.failedAgain).toBe(true);
    hook.rerender({
      q: { ...failed({ refetch, errorUpdatedAt: 2 }), data: ['rows'], error: null },
    });
    expect(hook.result.current.failed).toBe(false);
    expect(hook.result.current.failedAgain).toBe(false);
    hook.rerender({ q: refreshFailed({ refetch, errorUpdatedAt: 2 }) });
    expect(hook.result.current.failedAgain).toBe(false);
  });

  it('a Try again that works ends "still"', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(refreshFailed({ refetch }));
    void press(hook);
    await settle({ isError: true, errorUpdatedAt: 2 });
    void press(hook);
    await settle({ isError: false, errorUpdatedAt: 2 });
    expect(hook.result.current.failedAgain).toBe(false);
    expect(hook.result.current.failures).toBe(0);
  });

  it("a retry made another way (the editors' Reload) that fails counts as one", () => {
    const hook = mount(refreshFailed());
    act(() => hook.result.current.noteRetry({ isError: true, errorUpdatedAt: 2 }));
    expect(hook.result.current.failedAgain).toBe(true);
    act(() => hook.result.current.noteRetry({ isError: false, errorUpdatedAt: 2 }));
    expect(hook.result.current.failedAgain).toBe(false);
  });

  it('a double tap sends one request; the second tap answers null', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(failed({ refetch }));
    const first = press(hook);
    const second = press(hook);
    expect(refetch).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toBeNull();
    await settle({ isError: false, errorUpdatedAt: 1 });
    await expect(first).resolves.toEqual({ isError: false, errorUpdatedAt: 1 });
  });

  it('a refetch that throws is a failure, not a crash', async () => {
    const hook = mount(failed({ refetch: () => Promise.reject(new Error('boom')) }));
    let outcome: RetryResult | null = null;
    await act(async () => {
      outcome = await hook.result.current.tryAgain();
    });
    expect(outcome).toMatchObject({ isError: true });
    expect(hook.result.current.trying).toBe(false);
    expect(hook.result.current.failedAgain).toBe(true);
  });
});

describe('useLoadFailure, break-it: a key change during a retry', () => {
  it('pressed for one sport, another picked meanwhile: that one is not trying, and the failure is not its "still"', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(failed({ refetch }), 'badminton');
    const outcome = press(hook);
    hook.rerender({ q: loadingAgain({ refetch }), k: 'squash' });
    expect(hook.result.current.trying).toBe(false);
    expect(hook.result.current.failed).toBe(false);
    await settle({ isError: true, errorUpdatedAt: 2 });
    // Its answer is about a sport no longer on screen: the button does nothing with it.
    await expect(outcome).resolves.toBeNull();
    expect(hook.result.current.failedAgain).toBe(false);
    expect(hook.result.current.failures).toBe(0);
    hook.rerender({ q: failed({ refetch, errorUpdatedAt: 2 }), k: 'squash' });
    expect(hook.result.current.failed).toBe(true);
    expect(hook.result.current.failedAgain).toBe(false);
  });

  it("the new key's own Try again runs while the old one is on its way, and the old one ending does not end it", async () => {
    const a = controlled();
    const b = controlled();
    const hook = mount(failed({ refetch: a.refetch }), 'a');
    void press(hook);
    hook.rerender({ q: failed({ refetch: b.refetch, errorUpdatedAt: 5 }), k: 'b' });
    void press(hook);
    expect(b.refetch).toHaveBeenCalledTimes(1);
    expect(hook.result.current.trying).toBe(true);
    await a.settle({ isError: true, errorUpdatedAt: 6 });
    expect(hook.result.current.trying).toBe(true);
    expect(hook.result.current.failedAgain).toBe(false);
    await b.settle({ isError: true, errorUpdatedAt: 7 });
    expect(hook.result.current.trying).toBe(false);
    expect(hook.result.current.failedAgain).toBe(true);
  });

  it('back to the first key while its Try again is still on its way: busy, and another tap sends nothing', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(refreshFailed({ refetch }), 'a');
    void press(hook);
    hook.rerender({ q: loadingAgain({ refetch }), k: 'b' });
    hook.rerender({ q: refreshFailed({ refetch }), k: 'a' });
    expect(hook.result.current.trying).toBe(true);
    await expect(press(hook)).resolves.toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
    await settle({ isError: true, errorUpdatedAt: 2 });
    expect(hook.result.current.trying).toBe(false);
  });

  it('the remembered error belongs to its key: back to a key that failed before shows loading, not that error', () => {
    const hook = mount(failed(), 'a');
    expect(hook.result.current.error).toBe(offline);
    hook.rerender({ q: loadingAgain(), k: 'b' });
    hook.rerender({ q: loadingAgain(), k: 'a' });
    expect(hook.result.current.failed).toBe(false);
    expect(hook.result.current.error).toBeNull();
  });
});

describe('useLoadFailure, break-it: a failure that came from another page', () => {
  it('opened while a query that failed on another page loads again: loading, no error, no "still"', () => {
    const hook = mount(loadingAgain({ errorUpdatedAt: 7 }));
    expect(hook.result.current).toMatchObject({
      failed: false,
      error: null,
      trying: false,
      failedAgain: false,
      failures: 0,
    });
  });

  it('two pages on one query: one page\'s Try again and its "still" stay on that page', async () => {
    const { refetch, settle } = controlled();
    const here = mount(failed({ refetch }));
    const there = mount(failed({ refetch }));
    void press(there);
    expect(there.result.current.trying).toBe(true);
    expect(here.result.current.trying).toBe(false);
    await settle({ isError: true, errorUpdatedAt: 2 });
    const now = failed({ refetch, errorUpdatedAt: 2, error: stillOffline });
    there.rerender({ q: now });
    here.rerender({ q: now });
    expect(there.result.current.failedAgain).toBe(true);
    expect(here.result.current.failed).toBe(true);
    expect(here.result.current.error).toBe(stillOffline);
    expect(here.result.current.failedAgain).toBe(false);
  });

  it("opened while another page's Try again is on its way: its failure here is a first failure", async () => {
    const { refetch, settle } = controlled();
    const there = mount(failed({ refetch }));
    void press(there);
    const here = mount(loadingAgain({ refetch }));
    expect(here.result.current.failed).toBe(false);
    expect(here.result.current.trying).toBe(false);
    await settle({ isError: true, errorUpdatedAt: 2 });
    here.rerender({ q: failed({ refetch, errorUpdatedAt: 2 }) });
    expect(here.result.current.failed).toBe(true);
    expect(here.result.current.failedAgain).toBe(false);
  });
});

describe('useLoadFailure, break-it: an answer for a page no longer there (second review)', () => {
  it('the page goes while its Try again runs: the late answer is not about what is on screen', async () => {
    const { refetch, settle } = controlled();
    const hook = mount(failed({ refetch }));
    let answer: Promise<RetryResult | null> | undefined;
    act(() => {
      answer = hook.result.current.tryAgain();
    });
    hook.unmount();
    await settle({ isError: false, errorUpdatedAt: 1 });
    await expect(answer).resolves.toBeNull();
  });
});
