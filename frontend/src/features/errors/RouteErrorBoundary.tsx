import { House, RefreshCw } from 'lucide-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button, ButtonLink } from '@/components/ui';
import { useDocumentTitle } from '@/lib/useDocumentTitle';
import { ErrorPageLayout } from './ErrorPageLayout';
import NotFoundPage from './NotFoundPage';

/** A page's file (a lazy chunk) did not load: Chromium, Safari and Firefox word it differently. */
const CHUNK_LOAD_FAILED =
  /dynamically imported module|importing a module script failed|module script failed|failed to fetch/i;

function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_FAILED.test(error.message);
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Router error boundary: 404s from the router, failed lazy imports and render errors. Offline,
 * a page that was never opened before has no kept copy (the service worker keeps lazy pages only
 * once used), so the page says "You're offline", not that something broke (raters, 22 Dec 2026).
 * It renders outside RootLayout, so it names the tab itself (`useDocumentTitle`).
 */
export function RouteErrorBoundary() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const [title, text, retryLabel] = notFound
    ? ['Page not found', '', '']
    : isOffline()
      ? [
          "You're offline",
          'This page needs the internet to open. Connect to the internet, then try again.',
          'Try again',
        ]
      : isChunkLoadError(error)
        ? [
            "This page couldn't load",
            'Check your connection and try again. If it keeps happening, tell the sports office.',
            'Try again',
          ]
        : [
            'Something went wrong',
            'Please reload the page. If it keeps happening, tell the sports office.',
            'Reload page',
          ];
  useDocumentTitle(title);
  if (notFound) return <NotFoundPage />;
  if (error) console.error(error);

  const reload = () => window.location.reload();
  const home = (
    <ButtonLink to="/" variant="secondary" leadingIcon={House}>
      Go to the home page
    </ButtonLink>
  );
  return (
    <ErrorPageLayout
      title={title}
      text={text}
      actions={
        <>
          <Button leadingIcon={RefreshCw} onClick={reload}>
            {retryLabel}
          </Button>
          {home}
        </>
      }
    />
  );
}
