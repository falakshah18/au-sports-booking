import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';

/** The parts of a TanStack query result Try again needs. */
interface Retryable {
  data: unknown;
  isPlaceholderData: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<{ isError: boolean }>;
}

export interface TryAgain {
  /**
   * It never loaded (no data of its own) and failed while on this page: show the error, also
   * while it is asked for again (Try again, a poll, the network coming back, a refocus). TanStack
   * goes back to pending then, and a query with `keepPreviousData` fills in the last sport's or
   * day's data: neither a skeleton nor that old data may take the notice's place. A failure from
   * before (another page, an earlier visit to this sport) is not one: TanStack keeps its count, but
   * a page that opens while the request runs again shows it loading (round 5).
   */
  failed: boolean;
  /** Try again is running: the button shows `loading` and keeps focus. */
  trying: boolean;
  /** The last Try again failed too: the notice says "still", so the retry is not silent. */
  failedAgain: boolean;
  /** The query's error, or while it runs again (TanStack clears it with no data), the last one. */
  error: unknown;
  tryAgain: (event: MouseEvent<HTMLElement>) => void;
}

/** What this page has seen of one query (one sport and day): reset when the key changes. */
interface Seen {
  key: string;
  /** It failed with no data of its own while on this page: the notice is up. */
  shown: boolean;
  error: unknown;
  trying: boolean;
  failedAgain: boolean;
}

const fresh = (key: string): Seen => ({
  key,
  shown: false,
  error: null,
  trying: false,
  failedAgain: false,
});

/**
 * "Try again" on a notice or an error that goes away once it works (review of #354): the button
 * went with it, so keyboard focus fell to <body>. The notice stays while the request runs. If it
 * works and focus was on the button (or on <body>), focus moves to `fallback`, the page heading;
 * focus the person moved elsewhere meanwhile stays there (and `TryAgainButton` does the same when
 * the notice goes because a request on its own worked). If it fails, the notice stays, focus stays
 * on Try again and `failedAgain` makes it say "still".
 *
 * One rule (round 5): the notice is up from the moment this page sees the query fail with nothing
 * of its own to show, until data of its own comes in or `key` (the sport and day asked for)
 * changes. Everything here belongs to that key: a Try again for one sport says nothing about the
 * next.
 */
export function useTryAgain(
  query: Retryable,
  fallback: RefObject<HTMLElement | null>,
  key = '',
): TryAgain {
  const [seen, setSeen] = useState<Seen>(() => fresh(key));
  const ownData = query.data !== undefined && !query.isPlaceholderData;
  let now = seen.key === key ? seen : fresh(key);
  if (query.isError && !ownData) {
    if (!now.shown || now.error !== query.error) now = { ...now, shown: true, error: query.error };
  } else if (ownData && now.shown) {
    now = { ...now, shown: false };
  }
  const failed = now.shown;
  // It came right another way (a poll, the network coming back): the next failure is a new one,
  // not "still".
  if (now.failedAgain && !now.trying && !query.isError && !failed) {
    now = { ...now, failedAgain: false };
  }
  if (now !== seen) setSeen(now);

  // The key on screen, for a Try again that ends after another sport or day was picked.
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
  });
  const running = useRef<string | null>(null);

  async function run(clicked: HTMLElement) {
    const forKey = key;
    if (running.current === forKey) return;
    running.current = forKey;
    const mine = (change: Partial<Seen>) =>
      setSeen((state) => (state.key === forKey ? { ...state, ...change } : state));
    mine({ trying: true });
    try {
      const result = await query.refetch();
      // Another sport or day meanwhile: this result is not about what is on screen.
      if (current.current !== forKey) return;
      mine({ failedAgain: result.isError });
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (result.isError) {
        // The notice may have drawn a new button meanwhile: the one on screen now.
        const button = clicked.isConnected
          ? clicked
          : document.querySelector<HTMLElement>('[data-try-again]');
        if (lost) button?.focus();
      } else if (lost || active === clicked) {
        fallback.current?.focus();
      }
    } finally {
      if (running.current === forKey) running.current = null;
      mine({ trying: false });
    }
  }

  return {
    failed,
    trying: now.trying,
    failedAgain: now.failedAgain,
    error: query.error ?? now.error,
    tryAgain: (event) => void run(event.currentTarget),
  };
}
