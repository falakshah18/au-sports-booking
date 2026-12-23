import { House, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button, ButtonLink, EmptyState } from '@/components/ui';
import { isChunkLoadError } from './chunkLoadError';
import NotFoundPage from './NotFoundPage';

/** Router error boundary: 404s from the router, failed lazy imports and render errors. */
export function RouteErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  if (error) console.error(error);

  if (isChunkLoadError(error)) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <main id="main" className="flex min-h-dvh items-center justify-center px-4">
        <EmptyState
          icon={offline ? WifiOff : TriangleAlert}
          title="We couldn't load this page"
          text={
            offline
              ? "You're offline, and this page hasn't been saved on this device yet. Reconnect and try again."
              : "The page didn't finish loading. Check your connection and try again."
          }
          action={
            <>
              <Button leadingIcon={RefreshCw} onClick={() => window.location.reload()}>
                Try again
              </Button>
              <ButtonLink to="/" variant="secondary" leadingIcon={House}>
                Go to home
              </ButtonLink>
            </>
          }
        />
      </main>
    );
  }

  return (
    <main id="main" className="flex min-h-dvh items-center justify-center px-4">
      <EmptyState
        icon={TriangleAlert}
        title="Something went wrong"
        text="Please reload the page. If it keeps happening, tell the sports office."
        action={
          <>
            <Button leadingIcon={RefreshCw} onClick={() => window.location.reload()}>
              Reload page
            </Button>
            <ButtonLink to="/" variant="secondary" leadingIcon={House}>
              Go to home
            </ButtonLink>
          </>
        }
      />
    </main>
  );
}
