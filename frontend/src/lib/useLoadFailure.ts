import { useEffect, useRef, useState } from 'react';

/** What a retry answers. TanStack's `refetch()` result fits as it is. */
export interface RetryResult {
  isError: boolean;
  /** When the query last failed (TanStack `errorUpdatedAt`). */
  errorUpdatedAt?: number;
}

/** The parts of a TanStack query result the hook reads. A query result fits as it is. */
export interface FailingQuery {
  data: unknown;
  error: unknown;
  isPlaceholderData?: boolean;
  /** When it last failed: a failure after the last failed Try again is not "still". */
  errorUpdatedAt?: number;
  /**
   * Try again runs it. Every TanStack query has one; without it (a plain object in a test) Try
   * again sends nothing and answers null.
   */
  refetch?: () => Promise<RetryResult>;
}

export interface LoadFailure {
  /**
   * The load-error notice is up: the query failed with no data of its own while this page was
   * open, and nothing of its own has come in since (also while it is asked for again).
   */
  failed: boolean;
  /** The error the notice shows (the last one while it is asked for again), or null. */
  error: unknown;
  /** A Try again for this key is running: the button shows `loading` and keeps focus. */
  trying: boolean;
  /** The last Try again failed too, and nothing has happened since: the notice says "still". */
  failedAgain: boolean;
  /** Try agains in a row that failed ("Tried N times."); 0 when not `failedAgain`. */
  failures: number;
  /**
   * Ask again (one request per key at a time). Resolves with the answer, or null when nothing was
   * sent (one is on its way) or the answer is about a key no longer on screen.
   */
  tryAgain: () => Promise<RetryResult | null>;
  /** A retry made another way (an editor's Reload) counts as a Try again. */
  noteRetry: (result: RetryResult) => void;
}

/** What this hook has seen of one key (the sport and day, the filter, page or input asked for). */
interface Seen {
  key: string;
  /** It failed with no data of its own while this page was open: the notice is up. */
  shown: boolean;
  error: unknown;
  failures: number;
  /** When the last failed Try again failed (`errorUpdatedAt`). */
  failedAt: number;
}

const fresh = (key: string): Seen => ({ key, shown: false, error: null, failures: 0, failedAt: 0 });

/**
 * The one hook behind every "Try again" on a load that failed: the staff pages, Book a court, My
 * bookings and Terms, and the three Super admin editors (it replaced useLoadError, useTryAgain and
 * useRetry, 24 Dec 2026). Pair it with TryAgainButton, which keeps focus on the page.
 *
 * One rule for the notice (review of #354, rounds 3 to 5): it is up from the moment this hook sees
 * the query fail with no data of its own, and stays through any refetch (its Try again, a poll, the
 * network coming back, back to the tab) until data of its own comes in or `key` changes. TanStack
 * puts a query with no data back to `pending` to ask again, and `keepPreviousData` fills in the
 * previous key's data meanwhile: neither a skeleton nor that data takes the notice's place. Data of
 * its own with an error is a failed refresh: the data stays, no notice ("Couldn't refresh", with
 * the same Try again). A failure from before (another page, an earlier visit to this key) is not
 * shown while it loads again. Check `failed` before `isPending` and before placeholder rows.
 *
 * One rule for "still": the last Try again for this key failed, and since then nothing has come
 * right and no failure has come another way (a poll, back to the tab, `errorUpdatedAt`).
 *
 * Everything remembered belongs to `key`: a Try again for one sport, filter or page says nothing
 * about the next. Leave `key` out only for a query whose key never changes on the page.
 */
export function useLoadFailure(query: FailingQuery, key = ''): LoadFailure {
  const [seen, setSeen] = useState<Seen>(() => fresh(key));
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
  const trying = running.has(key);
  const ownData = query.data !== undefined && !query.isPlaceholderData;
  let now = seen.key === key ? seen : fresh(key);
  if (query.error && !ownData) {
    if (!now.shown || now.error !== query.error) now = { ...now, shown: true, error: query.error };
  } else if (ownData && now.shown) {
    now = { ...now, shown: false };
  }
  if (now.failures > 0 && !trying) {
    const cameRight = !query.error && !now.shown;
    const failedAnotherWay = (query.errorUpdatedAt ?? 0) > now.failedAt;
    if (cameRight || failedAnotherWay) now = { ...now, failures: 0 };
  }
  if (now !== seen) setSeen(now);

  // The key on screen and its last failure, for a Try again that ends after a render or two.
  const latest = useRef({ key, errorUpdatedAt: query.errorUpdatedAt ?? 0 });
  useEffect(() => {
    latest.current = { key, errorUpdatedAt: query.errorUpdatedAt ?? 0 };
  });
  // Decided at the tap, not a render later: a double tap sends one request.
  const inFlight = useRef<Set<string>>(new Set());
  // The page is still shown: an answer that comes after it has gone is about nothing on screen.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function record(forKey: string, result: RetryResult) {
    setSeen((state) => {
      if (state.key !== forKey) return state;
      if (!result.isError) return { ...state, failures: 0 };
      // Never older than the failure the page has seen: TanStack can settle refetch() before it
      // tells the page, and that render must not count as a failure another way.
      const failedAt = Math.max(result.errorUpdatedAt ?? 0, latest.current.errorUpdatedAt);
      return { ...state, failures: state.failures + 1, failedAt };
    });
  }

  async function tryAgain(): Promise<RetryResult | null> {
    const forKey = key;
    const refetch = query.refetch;
    if (!refetch || inFlight.current.has(forKey)) return null;
    inFlight.current.add(forKey);
    setRunning((keys) => new Set(keys).add(forKey));
    try {
      const result = await refetch().catch((): RetryResult => ({ isError: true }));
      record(forKey, result);
      // Another sport, filter or page meanwhile: this answer is not about what is on screen.
      return mounted.current && latest.current.key === forKey ? result : null;
    } finally {
      inFlight.current.delete(forKey);
      setRunning((keys) => {
        const left = new Set(keys);
        left.delete(forKey);
        return left;
      });
    }
  }

  return {
    failed: now.shown,
    error: now.shown ? (query.error ?? now.error) : null,
    trying,
    failedAgain: now.failures > 0,
    failures: now.failures,
    tryAgain,
    noteRetry: (result) => record(key, result),
  };
}
