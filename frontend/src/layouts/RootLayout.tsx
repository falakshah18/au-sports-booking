import { lazy, Suspense } from 'react';
import { Outlet, ScrollRestoration } from 'react-router';
import { SessionProvider } from '@/auth/SessionProvider';
import { env } from '@/lib/env';
import { RouteAnnouncer } from './components/RouteAnnouncer';
import { SkipLink } from './components/SkipLink';
import { useRouteHandle } from './routeHandle';

// Inline env check so production builds drop the dev-only persona switcher.
const PersonaSwitcher =
  import.meta.env.DEV && import.meta.env.VITE_USE_MOCKS === 'true'
    ? lazy(() => import('@/dev/PersonaSwitcher'))
    : null;

/** Root route: session, document title, skip link, scroll restoration, dev persona switcher. */
export function RootLayout() {
  const { title } = useRouteHandle();
  return (
    <SessionProvider>
      <title>
        {title
          ? `${title} · Ahmedabad University Sports Booking`
          : 'Ahmedabad University Sports Booking'}
      </title>
      <SkipLink />
      <RouteAnnouncer />
      <Outlet />
      <ScrollRestoration />
      {PersonaSwitcher && env.mockAreas.includes('auth') && (
        <Suspense fallback={null}>
          <PersonaSwitcher />
        </Suspense>
      )}
    </SessionProvider>
  );
}
