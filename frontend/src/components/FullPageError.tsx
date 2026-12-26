import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent } from 'react';
import { Button, EmptyState } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';

export interface FullPageErrorProps {
  title?: string;
  error?: unknown;
  onRetry?: () => void;
}

/** The server never answered (no network, a dropped connection, a timeout): status 0. */
function noAnswer(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}

/**
 * Whole-page error with a retry button (e.g. `GET /me` failed because the server is down).
 *
 * When the server never answered, it also tries again once each time the browser says it is back
 * online (F-08, cross-browser QA 25 Dec 2026): a page reloaded offline (the service worker serves
 * it) stayed on "You're offline" after the network came back, because TanStack's online state
 * starts as "online" and so saw no change to refetch on. One try per `online` event, never a loop;
 * an error the server answered with (a 500, a 403) still waits for Try again.
 */
export function FullPageError({
  title = "We couldn't load this page",
  error,
  onRetry,
}: FullPageErrorProps) {
  const retryNowOnline = useEffectEvent(() => {
    if (onRetry && noAnswer(error)) onRetry();
  });
  useEffect(() => {
    const onOnline = () => retryNowOnline();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={TriangleAlert}
        title={title}
        text={error ? getErrorMessage(error) : 'Please try again in a moment.'}
        action={
          onRetry && (
            <Button variant="secondary" leadingIcon={RefreshCw} onClick={onRetry}>
              Try again
            </Button>
          )
        }
      />
    </div>
  );
}
