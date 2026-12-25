import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

/*
 * Polling and the network (review of #354, 23 Dec 2026). The query client sends every request at
 * once, online or not (`networkMode: 'always'` in queryClient.ts, so an action offline fails at
 * once instead of running later). Left alone, a polled query would then fire, fail and retry
 * every interval while the device is offline, and the page would flip between error states. So
 * every `refetchInterval` in the app goes through here: it polls only while the device is online,
 * and when the device is back online TanStack's `refetchOnReconnect` (on by default) refetches a
 * query whose data has gone stale, then polling picks up again.
 */

const subscribe = (onChange: () => void) => onlineManager.subscribe(() => onChange());
const isOnline = () => onlineManager.isOnline();

/** Is the device online, as TanStack Query sees it? Re-renders the caller when that changes. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, isOnline, () => true);
}

/** How much slower a query polls while its last answer was an error. */
export const FAILING_BACKOFF = 4;

type PollInterval = (query?: { state: { status: string } }) => number | false;

/**
 * A `refetchInterval` that polls every `ms` while the device is online and stops while it is
 * offline. `false`, `0` or `undefined` never polls. For query options built outside a component
 * (`useQueries`); the hook that uses them calls `useOnline()` so the pause starts at once.
 *
 * While the last answer was an error it waits four intervals. Each failed poll is also retried once
 * (`queryClient.ts`), so at the normal pace a struggling API got twice the requests from every open
 * page. The first good answer restores the normal pace.
 */
export function pollWhileOnline(ms: number | false | undefined): PollInterval {
  return (query) => {
    if (!ms || ms <= 0 || !onlineManager.isOnline()) return false;
    return query?.state.status === 'error' ? ms * FAILING_BACKOFF : ms;
  };
}

/**
 * `pollWhileOnline(ms)` for a hook. It also re-renders the caller when the device goes offline or
 * back online, so TanStack reads the interval again straight away: on its own it reads it only
 * after the next poll, and that poll would be sent, fail and be retried offline.
 */
export function usePollWhileOnline(ms: number | false | undefined): PollInterval {
  useOnline();
  return pollWhileOnline(ms);
}
