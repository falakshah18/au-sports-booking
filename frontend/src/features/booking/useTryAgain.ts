import { useRef, useState, type MouseEvent, type RefObject } from 'react';

/** The parts of a TanStack query result Try again needs. */
interface Retryable {
  data: unknown;
  isPlaceholderData: boolean;
  isError: boolean;
  isFetching: boolean;
  errorUpdateCount: number;
  error: unknown;
  refetch: () => Promise<{ isError: boolean }>;
}

export interface TryAgain {
  /**
   * It never loaded (no data of its own) and failed: show the error, also while it is asked for
   * again (Try again, a poll, the network coming back, a refocus). TanStack goes back to pending
   * then, and a query with `keepPreviousData` fills in the last sport's or day's data: neither a
   * skeleton nor that old data may take the notice's place.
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

/**
 * "Try again" on a notice or an error that goes away once it works (review of #354): the button
 * went with it, so keyboard focus fell to <body>. The notice stays while the request runs. If it
 * works and focus was on the button (or on <body>), focus moves to `fallback`, the page heading;
 * focus the person moved elsewhere meanwhile stays there (and `TryAgainButton` does the same when
 * the notice goes because a request on its own worked). If it fails, the notice stays, focus stays
 * on Try again and `failedAgain` makes it say "still".
 */
export function useTryAgain(query: Retryable, fallback: RefObject<HTMLElement | null>): TryAgain {
  const [trying, setTrying] = useState(false);
  const [failedAgain, setFailedAgain] = useState(false);
  const [lastError, setLastError] = useState<unknown>(query.error);
  if (query.error && query.error !== lastError) setLastError(query.error);
  const ownData = query.data !== undefined && !query.isPlaceholderData;
  const failed =
    !ownData && (query.isError || trying || (query.errorUpdateCount > 0 && query.isFetching));
  // It came right another way (a poll, the network coming back, another sport or day): the next
  // failure is a new one, not "still".
  if (failedAgain && !trying && !query.isError && !failed) setFailedAgain(false);
  const running = useRef(false);

  async function run(clicked: HTMLElement) {
    if (running.current) return;
    running.current = true;
    setTrying(true);
    try {
      const result = await query.refetch();
      setFailedAgain(result.isError);
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (result.isError) {
        // The notice may have drawn a new button meanwhile: the one on screen now.
        const now = clicked.isConnected
          ? clicked
          : document.querySelector<HTMLElement>('[data-try-again]');
        if (lost) now?.focus();
      } else if (lost || active === clicked) {
        fallback.current?.focus();
      }
    } finally {
      running.current = false;
      setTrying(false);
    }
  }

  return {
    failed,
    trying,
    failedAgain,
    error: query.error ?? lastError,
    tryAgain: (event) => void run(event.currentTarget),
  };
}
