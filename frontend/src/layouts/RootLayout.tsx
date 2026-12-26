import { lazy, Suspense } from 'react';
import { Outlet, ScrollRestoration } from 'react-router';
import { SessionProvider } from '@/auth/SessionProvider';
import { InstallSheet } from '@/features/install/InstallSheet';
import { env } from '@/lib/env';
import { useDocumentTitle } from '@/lib/useDocumentTitle';
import { RouteAnnouncer } from './components/RouteAnnouncer';
import { SkipLink } from './components/SkipLink';
import { useRouteHandle } from './routeHandle';
import { useToastSpace } from './useToastSpace';

// Inline env check so production builds drop the dev-only persona switcher.
const PersonaSwitcher =
  import.meta.env.DEV && import.meta.env.VITE_USE_MOCKS === 'true'
    ? lazy(() => import('@/dev/PersonaSwitcher'))
    : null;

/**
 * Root route: session, document title, skip link, scroll restoration, the install popup (it decides
 * itself where it may show), the room pages keep under toasts (`--toast-space`) and the dev persona
 * switcher.
 */
export function RootLayout() {
  const { title } = useRouteHandle();
  useDocumentTitle(title);
  useToastSpace();
  return (
    <SessionProvider>
      <SkipLink />
      <RouteAnnouncer />
      <Outlet />
      <ScrollRestoration />
      <InstallSheet />
      {PersonaSwitcher && env.mockAreas.includes('auth') && (
        <Suspense fallback={null}>
          <PersonaSwitcher />
        </Suspense>
      )}
    </SessionProvider>
  );
}
