import { useEffect, useState } from 'react';
import { ApiError, DEFAULT_RETRY_AFTER_SECONDS } from './client';

/**
 * `true` while a 429 `RATE_LIMITED` error is cooling down: disable the button, and it re-enables
 * itself after `Retry-After` seconds (default 5). Pass the mutation's `error`.
 */
export function useRetryAfter(error: unknown): boolean {
  const limited = error instanceof ApiError && error.code === 'RATE_LIMITED';
  const seconds = limited ? (error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) : 0;
  const [expired, setExpired] = useState<unknown>(null);

  useEffect(() => {
    if (!limited) return;
    const timer = setTimeout(() => setExpired(error), seconds * 1000);
    return () => clearTimeout(timer);
  }, [error, limited, seconds]);

  return limited && expired !== error;
}
