import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/client';

/** Retry network/5xx errors once; never retry 4xx (they won't change on their own). */
function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

/**
 * `networkMode: 'always'`: every request is sent when it is asked for and, with no network, fails
 * at once with the usual message ("You're offline…", lib/api/errors.ts). TanStack's default
 * ('online') parks requests while the browser reports offline and runs them when it is back, so a
 * booking a student gave up on, or an admin's approval or cancel, went through unattended later,
 * and pages waited on a spinner with no message (raters, 22 Dec 2026). The service worker never
 * answers /api, so nothing is gained by waiting.
 *
 * `refetchOnReconnect: true` is set on purpose: with `networkMode: 'always'` TanStack turns it off
 * by default, and nothing on screen refreshed when the network came back (review of #354). A
 * query refetches on reconnect only when its data is stale, so a flapping network sends no burst.
 * Polling pauses while offline (`pollWhileOnline`, lib/polling.ts) instead of failing every
 * interval.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: 'always',
        retry: shouldRetry,
        staleTime: 15_000,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        // Polling pauses in hidden tabs and refetches on focus. A failed poll keeps the last good
        // data (TanStack default); pages read `couldntRefresh(query)` to show a notice.
        refetchIntervalInBackground: false,
      },
      mutations: {
        networkMode: 'always',
        retry: false,
      },
    },
  });
}
