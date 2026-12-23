import { useRef, useState, type MouseEvent, type RefObject } from 'react';

/** The parts of a TanStack query result Try again needs. */
interface Retryable {
  isError: boolean;
  error: unknown;
  refetch: () => Promise<{ isError: boolean }>;
}

export interface TryAgain {
  /** It is running: keep the notice on screen (the button shows `loading` and keeps focus). */
  trying: boolean;
  /** The last Try again failed too: the notice says "still", so the retry is not silent. */
  failedAgain: boolean;
  /** The query's error, or while it runs again (TanStack clears it with no data), the last one. */
  error: unknown;
  tryAgain: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * "Try again" on a notice or an error that goes away once it works (review of #354): the button
 * went with it, so keyboard focus fell to <body>. While the request runs the notice stays (no
 * skeleton in its place). If it works and focus was on the button (or on <body>), focus moves to
 * `fallback`, the page heading; focus the person moved elsewhere meanwhile stays there. If it
 * fails, the notice stays, focus stays on the button and `failedAgain` makes it say "still".
 */
export function useTryAgain(query: Retryable, fallback: RefObject<HTMLElement | null>): TryAgain {
  const [trying, setTrying] = useState(false);
  const [failedAgain, setFailedAgain] = useState(false);
  const [lastError, setLastError] = useState<unknown>(query.error);
  if (query.error && query.error !== lastError) setLastError(query.error);
  // It came right another way (a poll, the network coming back, another sport or day): the next
  // failure is a new one, not "still".
  if (failedAgain && !trying && !query.isError) setFailedAgain(false);
  const running = useRef(false);

  async function run(button: HTMLElement) {
    if (running.current) return;
    running.current = true;
    setTrying(true);
    try {
      const result = await query.refetch();
      setFailedAgain(result.isError);
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (result.isError) {
        if (lost && button.isConnected) button.focus();
      } else if (lost || active === button) {
        fallback.current?.focus();
      }
    } finally {
      running.current = false;
      setTrying(false);
    }
  }

  return {
    trying,
    failedAgain,
    error: query.error ?? lastError,
    tryAgain: (event) => void run(event.currentTarget),
  };
}
