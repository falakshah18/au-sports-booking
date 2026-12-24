import { useState } from 'react';

/** What this hook has seen of one query key. */
interface Seen {
  key: string;
  /** It failed with no data of its own while this page was open: the notice is up. */
  shown: boolean;
  error: unknown;
}

const fresh = (key: string): Seen => ({ key, shown: false, error: null });

/**
 * The error a staff page's load-error notice shows, or null. One rule, the same as Try again on
 * the student pages (features/booking/useTryAgain.ts): the notice is up from the moment this hook
 * sees the query fail with no data of its own, and stays through any refetch (its Try again, a
 * poll, the network coming back, back to the tab) until data of its own comes in or `key` (the
 * filter, page or input asked for) changes. Everything remembered belongs to that key.
 *
 * Why: TanStack puts a query with no data back to `pending` for a retry (the notice gave way to a
 * skeleton, and "Try again" went from under focus; round 3), and `keepPreviousData` fills in the
 * previous filter's rows meanwhile (they took the notice's place; round 4). Data of its own with
 * an error is a failed refresh: the data stays, no notice (networkMode 'always'). An error from
 * before (another visit, or a filter left and come back to) is not shown while it loads again: it
 * showed that error, possibly another filter's (round 5). Check it before `isPending`, and before
 * showing placeholder rows. Leave `key` out only for a query whose key never changes on the page.
 */
export function useLoadError(
  query: { data: unknown; error: unknown; isPlaceholderData?: boolean },
  key = '',
): unknown {
  const [seen, setSeen] = useState<Seen>(() => fresh(key));
  const ownData = query.data !== undefined && !query.isPlaceholderData;
  let now = seen.key === key ? seen : fresh(key);
  if (query.error && !ownData) {
    if (!now.shown || now.error !== query.error) now = { key, shown: true, error: query.error };
  } else if (ownData && now.shown) {
    now = { ...now, shown: false };
  }
  if (now !== seen) setSeen(now);
  return now.shown ? (query.error ?? now.error) : null;
}
