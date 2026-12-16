import { configure, screen } from '@testing-library/react';
import { Outlet } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FullPageSpinner } from '@/components/ui';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { routes } from '@/router';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';

// The route lazy-loads the page; give findBy room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 4_000 });
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.events.removeAllListeners();
  server.resetHandlers();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

function renderBlocksRoute(me: ReturnType<typeof makeMe>) {
  return renderRoutes(
    [
      {
        element: <Outlet />,
        hydrateFallbackElement: <FullPageSpinner />,
        children: routes[0].children,
      },
    ],
    {
      initialPath: '/admin/blocks',
      session: makeSession(me),
      queryClient: createTestQueryClient(),
    },
  );
}

describe('/admin/blocks route guard', () => {
  it('renders the Block courts page for an Admin with block_courts in server permissions', async () => {
    setPersonaId('admin');
    const paths: string[] = [];
    server.events.on('request:start', ({ request }) => {
      paths.push(new URL(request.url).pathname);
    });

    renderBlocksRoute(
      makeMe({
        id: 'u-ravi',
        role: 'admin',
        full_name: 'Ravi Kumar',
        verified_until: null,
        permissions: [
          'view_dashboard',
          'view_bookings',
          'manage_bookings',
          'review_ids',
          'block_courts',
          'view_history',
        ],
      }),
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Block courts' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Coming up' })).toBeInTheDocument();
    expect(paths).not.toContain('/api/v1/admin/settings');
  });

  it('shows NoAccess when server permissions omit block_courts for an Admin', async () => {
    setPersonaId('admin');
    renderBlocksRoute(
      makeMe({
        id: 'u-ravi',
        role: 'admin',
        full_name: 'Ravi Kumar',
        verified_until: null,
        permissions: ['view_dashboard', 'view_bookings', 'manage_bookings', 'view_history'],
      }),
    );

    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/admin');
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Block courts' }),
    ).not.toBeInTheDocument();
  });

  it('renders the page for an Admin with the default permissions from GET /me', async () => {
    setPersonaId('admin');
    renderBlocksRoute(
      makeMe({ id: 'u-ravi', role: 'admin', full_name: 'Ravi Kumar', verified_until: null }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Block courts' }),
    ).toBeInTheDocument();
    expect(screen.queryByText("You don't have access to this page")).not.toBeInTheDocument();
  });
});
