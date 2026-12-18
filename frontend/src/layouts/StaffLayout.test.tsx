import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { StaffHomeSummary, StaffRole } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { StaffLayout } from './StaffLayout';

const SUMMARY: StaffHomeSummary = {
  date: '2026-12-11',
  server_time: '2026-12-11T14:20:00+05:30',
  ids_waiting: { count: 7, oldest_waiting_since: null },
  starting_soon: null,
  upcoming_blocks: null,
  today: {
    bookings_today: 0,
    bookings_same_weekday_last_week: 0,
    courts_in_use_now: 0,
    courts_active: 0,
    cancellations_today: 0,
    free_times_today: 0,
    access_ending_soon: 0,
  },
};

function renderAs(role: StaffRole) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
  // makeMe gives staff the server's permission list for the role (as GET /me does).
  const me = makeMe({ role, full_name: 'Sonia Mehta', verified_until: null });
  return renderRoutes(
    [
      {
        path: '/admin',
        element: <StaffLayout />,
        children: [{ index: true, element: <p>Home page</p> }],
      },
    ],
    { initialPath: '/admin', session: makeSession(me), queryClient },
  );
}

/** The visible label of a nav link (drops the decorative badge and screen-reader-only extras). */
function label(link: HTMLElement): string {
  const copy = link.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"], .sr-only').forEach((node) => node.remove());
  return copy.textContent?.trim() ?? '';
}

const sidebarLabels = () =>
  within(screen.getByRole('navigation', { name: 'Staff' }))
    .getAllByRole('link')
    .map(label);

const tabLabels = () =>
  within(screen.getByRole('navigation', { name: 'Staff tabs' }))
    .getAllByRole('link')
    .map(label);

describe('StaffLayout navigation by role (hidden, not disabled)', () => {
  it('Super admin sees everything', () => {
    renderAs('super_admin');
    expect(sidebarLabels()).toEqual([
      'Home',
      'Today',
      'ID checks',
      'Block courts',
      'History & export',
      'Staff & roles',
      'Sports & courts',
      'Booking rules',
      'Rules & regulations',
      'Activity log',
    ]);
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
    expect(screen.getAllByText('Super admin').length).toBeGreaterThan(0);
  });

  it('Admin sees everything except Sports & courts, Booking rules and Rules & regulations', () => {
    renderAs('admin');
    expect(sidebarLabels()).toEqual([
      'Home',
      'Today',
      'ID checks',
      'Block courts',
      'History & export',
      'Staff & roles',
      'Activity log',
    ]);
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
    expect(screen.queryByRole('link', { name: /Booking rules/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Sports & courts/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Rules & regulations/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('Admin').length).toBeGreaterThan(0);
  });

  it('never shows removed pages or a view-only notice', () => {
    for (const role of ['super_admin', 'admin'] as const) {
      const { unmount } = renderAs(role);
      for (const name of [/Courts & spots/, /Programmes/, /Help & how-to/]) {
        expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
      }
      expect(screen.queryByText(/View only/)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('shows the IDs-waiting badge (with words for screen readers) to ID approvers', () => {
    renderAs('admin');
    expect(screen.getByRole('link', { name: 'ID checks, 7 waiting' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'IDs, 7 waiting' })).toBeInTheDocument();
  });

  it('always offers Sign out', () => {
    renderAs('admin');
    expect(screen.getAllByRole('button', { name: 'Sign out' }).length).toBeGreaterThan(0);
  });
});

describe('StaffLayout wordmark link (#107)', () => {
  it('is a 44 px touch target in the desktop and the mobile header, named once, with no image', () => {
    renderAs('admin');
    const [desktop, mobile] = screen.getAllByRole('link', { name: 'AU Sports Booking home' });
    expect(desktop).toHaveAttribute('href', '/admin');
    expect(desktop).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    expect(mobile).toHaveClass('inline-flex', 'min-h-11', 'min-w-11', 'justify-center');
    // The link's name is its aria-label alone, so a screen reader does not read the text twice.
    expect(screen.getAllByRole('link', { name: /AU Sports Booking/ })).toHaveLength(2);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(within(desktop).getByText('AU Sports Booking')).toBeInTheDocument();
    expect(mobile).toHaveTextContent('AU Sports Booking');
  });
});

describe('StaffLayout with server permissions from GET /me', () => {
  function renderWithPermissions(permissions: string[]) {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
    const me = makeMe({
      role: 'admin',
      verified_until: null,
      permissions,
    });
    renderRoutes(
      [
        {
          path: '/admin',
          element: <StaffLayout />,
          children: [{ index: true, element: <p>Home page</p> }],
        },
      ],
      { initialPath: '/admin', session: makeSession(me), queryClient },
    );
  }

  it('shows Block courts and the Block tab when server permissions include block_courts', () => {
    renderWithPermissions([
      'view_dashboard',
      'view_bookings',
      'manage_bookings',
      'review_ids',
      'block_courts',
      'view_history',
    ]);
    expect(sidebarLabels()).toEqual([
      'Home',
      'Today',
      'ID checks',
      'Block courts',
      'History & export',
    ]);
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
    expect(screen.getByRole('link', { name: /Block courts/ })).toBeInTheDocument();
  });

  it('hides ID checks when the server says the Admin may not review IDs', () => {
    renderWithPermissions(['view_dashboard', 'view_bookings', 'manage_bookings', 'view_history']);
    expect(sidebarLabels()).toEqual(['Home', 'Today', 'History & export']);
    expect(tabLabels()).toEqual(['Home', 'Today', 'More']);
  });

  it('keeps Block courts visible when ID checks are removed but block_courts is granted', () => {
    renderWithPermissions([
      'view_dashboard',
      'view_bookings',
      'manage_bookings',
      'block_courts',
      'view_history',
    ]);
    expect(sidebarLabels()).toEqual(['Home', 'Today', 'Block courts', 'History & export']);
    expect(tabLabels()).toEqual(['Home', 'Today', 'Block', 'More']);
  });
});
