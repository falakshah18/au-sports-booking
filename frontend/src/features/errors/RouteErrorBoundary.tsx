import { House, RefreshCw, TriangleAlert } from 'lucide-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button, ButtonLink, EmptyState } from '@/components/ui';
import NotFoundPage from './NotFoundPage';

/** Router error boundary: 404s from the router, failed lazy imports and render errors. */
export function RouteErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  if (error) console.error(error);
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
