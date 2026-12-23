import {
  focusManager,
  MutationObserver,
  onlineManager,
  QueryObserver,
} from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { couldntRefresh } from '@/lib/api/queries';
import { createQueryClient } from './queryClient';

describe('createQueryClient defaults', () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('retries network/5xx once and never 4xx; mutations are never retried', () => {
    const { queries, mutations } = createQueryClient().getDefaultOptions();
    const retry = queries!.retry as (count: number, error: unknown) => boolean;
    expect(retry(0, new ApiError(0, 'NETWORK_ERROR', 'x'))).toBe(true);
    expect(retry(0, new ApiError(0, 'TIMEOUT', 'x'))).toBe(true);
    expect(retry(0, new ApiError(502, 'SERVER_ERROR', 'x'))).toBe(true);
    expect(retry(1, new ApiError(502, 'SERVER_ERROR', 'x'))).toBe(false);
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      expect(retry(0, new ApiError(status, 'X', 'x'))).toBe(false);
    }
    expect(mutations!.retry).toBe(false);
    expect(queries!.refetchIntervalInBackground).toBe(false);
    expect(queries!.refetchOnWindowFocus).toBe(true);
  });

  it('a polling query stops while the tab is hidden and refetches when it is shown again', async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    client.mount(); // as QueryClientProvider does: listens to focus changes
    const queryFn = vi.fn(() => Promise.resolve(Date.now()));
    const observer = new QueryObserver(client, {
      queryKey: ['poll'],
      queryFn,
      refetchInterval: 15_000,
      staleTime: 0,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(queryFn).toHaveBeenCalledTimes(2);

    focusManager.setFocused(false); // tab hidden
    await vi.advanceTimersByTimeAsync(120_000);
    expect(queryFn).toHaveBeenCalledTimes(2);

    focusManager.setFocused(true); // back in front: refetch on focus, then polling resumes
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(queryFn).toHaveBeenCalledTimes(4);
    unsubscribe();
    client.unmount();
  });

  it('a failed poll keeps the last good data and couldntRefresh() reports it', async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    let fail = false;
    const observer = new QueryObserver(client, {
      queryKey: ['poll-fail'],
      queryFn: () =>
        fail ? Promise.reject(new ApiError(400, 'X', 'x')) : Promise.resolve('good data'),
      refetchInterval: 15_000,
      staleTime: 0,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(couldntRefresh(observer.getCurrentResult())).toBe(false);
    fail = true;
    await vi.advanceTimersByTimeAsync(15_000);
    const result = observer.getCurrentResult();
    expect(result.data).toBe('good data');
    expect(couldntRefresh(result)).toBe(true);
    fail = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(couldntRefresh(observer.getCurrentResult())).toBe(false);
    unsubscribe();
  });
});

/*
 * Raters on the student and staff panels (22 Dec 2026): with the network gone, TanStack Query's
 * default ('online') parked mutations silently and ran them when the network came back, so a
 * student who gave up still got the booking and an admin's approval or cancel ran unattended
 * later. Every request now runs at once and fails fast with the normal network message.
 */
describe('offline behaviour', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    vi.useRealTimers();
  });

  it('runs queries and mutations whatever the browser says about the network', () => {
    const { queries, mutations } = createQueryClient().getDefaultOptions();
    expect(queries!.networkMode).toBe('always');
    expect(mutations!.networkMode).toBe('always');
  });

  it('offline, a mutation is sent at once and fails, instead of waiting to run later', async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    const mutationFn = vi.fn(() => Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'x')));
    const observer = new MutationObserver<unknown, unknown, string>(client, { mutationFn });
    await expect(observer.mutate('book court 3')).rejects.toBeInstanceOf(ApiError);
    expect(mutationFn).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().isPaused).toBe(false);
    expect(observer.getCurrentResult().status).toBe('error');
    // Coming back online must not replay it.
    onlineManager.setOnline(true);
    await Promise.resolve();
    expect(mutationFn).toHaveBeenCalledTimes(1);
  });

  it('offline then online then offline (flapping): one tap is one request, never queued', async () => {
    const client = createQueryClient();
    const mutationFn = vi.fn(() => Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'x')));
    const observer = new MutationObserver(client, { mutationFn });
    for (const online of [false, true, false, true, false]) {
      onlineManager.setOnline(online);
      await observer.mutate(undefined).catch(() => undefined);
    }
    expect(mutationFn).toHaveBeenCalledTimes(5);
    expect(
      client
        .getMutationCache()
        .getAll()
        .filter((m) => m.state.isPaused),
    ).toEqual([]);
  });

  /*
   * Review of #354: TanStack turns `refetchOnReconnect` off by default when `networkMode` is
   * 'always', so nothing on screen refreshed when the network came back. It is on again.
   */
  it('back online, a stale query refetches once (refetchOnReconnect stays on)', async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    client.mount(); // as QueryClientProvider does: listens to online changes
    const queryFn = vi.fn(() => Promise.resolve(Date.now()));
    const observer = new QueryObserver(client, {
      queryKey: ['reconnect'],
      queryFn,
      staleTime: 5_000,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(client.getDefaultOptions().queries!.refetchOnReconnect).toBe(true);

    onlineManager.setOnline(false);
    await vi.advanceTimersByTimeAsync(60_000);
    onlineManager.setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
    client.unmount();
  });

  it('back online, data that is still fresh is not fetched again (no burst on a flapping network)', async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    client.mount();
    const queryFn = vi.fn(() => Promise.resolve(Date.now()));
    const observer = new QueryObserver(client, { queryKey: ['fresh'], queryFn, staleTime: 5_000 });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i += 1) {
      onlineManager.setOnline(false);
      await vi.advanceTimersByTimeAsync(200);
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
    client.unmount();
  });

  it('offline, a query fetches and ends in an error the page can show, not a spinner forever', async () => {
    vi.useFakeTimers();
    onlineManager.setOnline(false);
    const client = createQueryClient();
    const observer = new QueryObserver(client, {
      queryKey: ['offline-query'],
      queryFn: () => Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'x')),
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(5_000); // the one retry
    const result = observer.getCurrentResult();
    expect(result.fetchStatus).toBe('idle');
    expect(result.status).toBe('error');
    unsubscribe();
  });
});
