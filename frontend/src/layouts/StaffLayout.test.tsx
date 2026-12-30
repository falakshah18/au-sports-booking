import { act, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me, StaffHomeSummary, StaffRole } from '@/lib/api/types';
import { useSurface } from '@/components/ui';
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
    players_today: 0,
  },
};

function renderAs(role: StaffRole, overrides: Partial<Me> = {}) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
  // makeMe gives staff the server's permission list for the role (as GET /me does), and
  // can_book true for an @ahduni.edu.in address (ADR-017).
  const me = makeMe({ role, full_name: 'Sonia Mehta', verified_until: null, ...overrides });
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
      'Book a court',
      'My bookings',
      'History & export',
      'Staff & roles',
      'Sports & courts',
      'Booking rules',
      'Rules & regulations',
      'Privacy notice',
      'Activity log',
    ]);
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
    expect(screen.getAllByText('Super admin').length).toBeGreaterThan(0);
  });

  it('Admin sees everything except Sports & courts, Booking rules, Rules & regulations and Privacy notice', () => {
    renderAs('admin');
    expect(sidebarLabels()).toEqual([
      'Home',
      'Today',
      'ID checks',
      'Block courts',
      'Book a court',
      'My bookings',
      'History & export',
      'Staff & roles',
      'Activity log',
    ]);
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
    expect(screen.queryByRole('link', { name: /Booking rules/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Sports & courts/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Rules & regulations/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Privacy notice/ })).not.toBeInTheDocument();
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

describe('StaffLayout: booking a court for yourself (ADR-017)', () => {
  it('lists Book a court and My bookings under "Your bookings", opening the booking pages', () => {
    renderAs('admin');
    const group = screen.getByRole('list', { name: 'Your bookings' });
    expect(within(group).getByRole('link', { name: 'Book a court' })).toHaveAttribute(
      'href',
      '/book',
    );
    expect(within(group).getByRole('link', { name: 'My bookings' })).toHaveAttribute(
      'href',
      '/my-bookings',
    );
    // The mobile tabs stay the five staff tabs; booking is on the More page.
    expect(tabLabels()).toEqual(['Home', 'Today', 'IDs', 'Block', 'More']);
  });

  it('hides them (never disabled) from a personal-account Super admin who cannot book', () => {
    renderAs('super_admin', { email: 'owner.personal@gmail.com' });
    expect(screen.queryByRole('list', { name: 'Your bookings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Book a court' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'My bookings' })).not.toBeInTheDocument();
    // Every Super admin page is still there.
    expect(screen.getByRole('link', { name: 'Booking rules' })).toBeInTheDocument();
  });

  it('follows can_book from GET /me, not the email', () => {
    renderAs('admin', { can_book: false });
    expect(screen.queryByRole('link', { name: 'Book a court' })).not.toBeInTheDocument();
  });
});

describe('StaffLayout home link: the official logo, never "AU"', () => {
  it('is a 44 px touch target in the desktop and the mobile header, named once', () => {
    renderAs('admin');
    const [desktop, mobile] = screen.getAllByRole('link', {
      name: 'Ahmedabad University Sports Booking home',
    });
    expect(desktop).toHaveAttribute('href', '/admin');
    expect(mobile).toHaveAttribute('href', '/admin');
    expect(desktop).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    expect(mobile).toHaveClass('inline-flex', 'min-h-11', 'min-w-11', 'justify-center');
    // The link's name is its aria-label alone, so a screen reader does not read it twice.
    expect(
      screen.getAllByRole('link', { name: /Ahmedabad University Sports Booking/ }),
    ).toHaveLength(2);
  });

  it('shows the white logo on the desktop bar and the white mark alone on the phone bar', () => {
    renderAs('super_admin');
    const [desktop, mobile] = screen.getAllByRole('link', {
      name: 'Ahmedabad University Sports Booking home',
    });
    const desktopLogo = within(desktop).getByRole('img', { name: 'Ahmedabad University' });
    const mobileMark = within(mobile).getByRole('img', { name: 'Ahmedabad University' });
    expect(desktopLogo.getAttribute('src')).toMatch(/au-logo-reverse\.webp/);
    expect(mobileMark.getAttribute('src')).toMatch(/au-mark-reverse\.webp/);
  });

  it('never shows the University as "AU" anywhere in the shell', () => {
    for (const role of ['super_admin', 'admin'] as const) {
      const { container, unmount } = renderAs(role);
      expect(container.textContent).not.toMatch(/\bAU\b/);
      for (const element of container.querySelectorAll('[aria-label], [alt], [title]')) {
        for (const attr of ['aria-label', 'alt', 'title']) {
          expect(element.getAttribute(attr) ?? '').not.toMatch(/\bAU\b/);
        }
      }
      unmount();
    }
  });
});

describe('StaffLayout in the AU Native look (21 Dec)', () => {
  function SurfaceProbe() {
    return <p>Surface: {useSurface()}</p>;
  }

  function renderWithProbe(role: StaffRole = 'admin') {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
    return renderRoutes(
      [
        {
          path: '/admin',
          element: <StaffLayout />,
          children: [
            { index: true, element: <SurfaceProbe /> },
            { path: 'today', element: <SurfaceProbe />, handle: { title: 'Today' } },
          ],
        },
      ],
      {
        initialPath: '/admin/today',
        session: makeSession(makeMe({ role, verified_until: null })),
        queryClient,
      },
    );
  }

  it('gives every staff page the native surface, so sheets and banners take the native look', () => {
    renderWithProbe();
    expect(screen.getByText('Surface: native')).toBeInTheDocument();
  });

  it('draws the paper ground through .staff-shell and keeps the AU Red top bar and phone bar', () => {
    const { container } = renderWithProbe();
    expect(container.querySelector('.staff-shell')).not.toBeNull();
    const bars = container.querySelectorAll('header');
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar).toHaveClass('bg-au-red', 'text-white', 'on-dark');
    expect(screen.getByRole('complementary', { name: 'Sports office menu' })).toHaveClass(
      'bg-paper',
    );
  });

  it('names the second sidebar group "Manage", not "More"', () => {
    renderWithProbe('super_admin');
    const manage = screen.getByRole('list', { name: 'Manage' });
    expect(within(manage).getByRole('link', { name: 'Booking rules' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'More' })).not.toBeInTheDocument();
  });

  it('marks the current page white with an AU Red bar; the others stay plain', () => {
    renderWithProbe();
    const nav = screen.getByRole('navigation', { name: 'Staff' });
    const current = within(nav).getByRole('link', { name: 'Today' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveClass('bg-white', 'font-semibold', 'text-au-red', 'before:bg-au-red');
    const other = within(nav).getByRole('link', { name: 'Home' });
    expect(other).not.toHaveAttribute('aria-current');
    expect(other).not.toHaveClass('bg-white');
    expect(other).toHaveClass('text-charcoal');
  });

  it('puts the page title in the phone app bar, or "Sports Office" when the page has none', async () => {
    const { router } = renderWithProbe();
    const phoneBar = screen.getAllByRole('banner')[1];
    expect(within(phoneBar).getByText('Today')).toBeInTheDocument();
    await act(() => router.navigate('/admin'));
    expect(within(screen.getAllByRole('banner')[1]).getByText('Sports Office')).toBeInTheDocument();
  });
});

describe('StaffLayout under attack: odd summaries and names', () => {
  function renderWithSummary(summary: StaffHomeSummary | undefined, me: Partial<Me> = {}) {
    const queryClient = createTestQueryClient();
    if (summary) queryClient.setQueryData(queryKeys.admin.home, summary);
    // Stop the layout asking the network: the summary stays what the test put in (or nothing).
    queryClient.setQueryDefaults(queryKeys.admin.home, { enabled: false });
    return renderRoutes(
      [
        {
          path: '/admin',
          element: <StaffLayout />,
          children: [{ index: true, element: <p>Home page</p> }],
        },
      ],
      {
        initialPath: '/admin',
        session: makeSession(makeMe({ role: 'admin', verified_until: null, ...me })),
        queryClient,
      },
    );
  }

  it('shows no badge (and no "0 waiting") when nobody is waiting', () => {
    renderWithSummary({ ...SUMMARY, ids_waiting: { count: 0, oldest_waiting_since: null } });
    expect(screen.getByRole('link', { name: 'ID checks' })).toBeInTheDocument();
    expect(screen.queryByText(/waiting/)).not.toBeInTheDocument();
  });

  it('shows no badge when ids_waiting is null or the summary has not loaded', () => {
    const { unmount } = renderWithSummary({ ...SUMMARY, ids_waiting: null });
    expect(screen.getByRole('link', { name: 'ID checks' })).toBeInTheDocument();
    unmount();
    renderWithSummary(undefined);
    expect(screen.getByRole('link', { name: 'ID checks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'IDs' })).toBeInTheDocument();
  });

  it('a large count is shown in full, in words for screen readers too', () => {
    renderWithSummary({ ...SUMMARY, ids_waiting: { count: 1234, oldest_waiting_since: null } });
    expect(screen.getByRole('link', { name: 'ID checks, 1234 waiting' })).toBeInTheDocument();
  });

  it('a hostile name in the account menu stays text', () => {
    const { container } = renderWithSummary(SUMMARY, {
      full_name: '<img src=x onerror=alert(1)>',
    });
    expect(container.querySelector('img[src="x"]')).toBeNull();
  });
});

describe('StaffLayout: the Privacy notice page is for Super admins only', () => {
  it('lists Privacy notice under Manage for a Super admin, opening /admin/privacy', () => {
    renderAs('super_admin');
    const manage = screen.getByRole('list', { name: 'Manage' });
    expect(within(manage).getByRole('link', { name: 'Privacy notice' })).toHaveAttribute(
      'href',
      '/admin/privacy',
    );
  });

  it('hides it from an Admin, even when the server list is the Admin role list', () => {
    renderAs('admin');
    expect(screen.queryByRole('link', { name: 'Privacy notice' })).not.toBeInTheDocument();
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
      // Only the permission-driven items are under test here.
      can_book: false,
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

/* Raters 22 Dec 2026 (tablet T10, android A14, a11y A6/A21). */
function renderAt(path: string) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
  const me = makeMe({ role: 'super_admin', full_name: 'Sonia Mehta', verified_until: null });
  return renderRoutes(
    [
      {
        path: '/admin',
        element: <StaffLayout />,
        children: [
          { index: true, element: <p>Home page</p> },
          { path: 'history', element: <p>History page</p> },
          { path: 'audit', element: <p>Activity page</p> },
        ],
      },
    ],
    { initialPath: path, session: makeSession(me), queryClient },
  );
}

describe('StaffLayout — rater fixes', () => {
  it.each(['/admin/history', '/admin/audit'])(
    'on %s the phone tabs mark "More" as the current section',
    (path) => {
      renderAt(path);
      const tabs = screen.getByRole('navigation', { name: 'Staff tabs' });
      const more = within(tabs).getByRole('link', { name: 'More' });
      expect(more).toHaveClass('text-au-red', 'font-semibold');
      expect(more).toHaveAttribute('aria-current', 'true');
      expect(within(tabs).getByRole('link', { name: 'Home' })).not.toHaveClass('text-au-red');
    },
  );

  it('keeps the current page visible in Windows high contrast (an outline, not only a fill)', () => {
    renderAt('/admin/history');
    const sidebar = screen.getByRole('navigation', { name: 'Staff' });
    const current = within(sidebar).getByRole('link', { name: 'History & export' });
    expect(current.className).toMatch(/forced-colors:outline-\[Highlight\]/);
    const tabs = screen.getByRole('navigation', { name: 'Staff tabs' });
    expect(within(tabs).getByRole('link', { name: 'More' }).className).toMatch(
      /forced-colors:outline-\[Highlight\]/,
    );
  });

  it('pads the page for the notch and rounded corners of a phone held sideways', () => {
    renderAt('/admin');
    const main = document.getElementById('main')!;
    expect(main.className).toMatch(/pl-\[max\(1\.25rem,env\(safe-area-inset-left\)\)\]/);
    expect(main.className).toMatch(/pr-\[max\(1\.25rem,env\(safe-area-inset-right\)\)\]/);
    // The page ends clear of the tab bar and the home indicator, or of the install card or a
    // toast while one shows (whichever needs more; F-10); the app bar keeps the insets too.
    expect(main.className).toContain(
      'pb-[max(calc(var(--spacing-tabbar)+env(safe-area-inset-bottom)+2rem),var(--install-card-space,0px),var(--toast-space,0px))]',
    );
    const bars = Array.from(document.querySelectorAll('header > div'));
    expect(
      bars.some((bar) => /pl-\[max\(1rem,env\(safe-area-inset-left\)\)\]/.test(bar.className)),
    ).toBe(true);
  });
});

/* Super admin raters 22 Dec 2026 (SAD-02, tablet V6): at 1280x800 the sidebar hid "Activity log"
   with no cue, and the current page could sit out of view. */
describe('StaffLayout — sidebar that does not fit', () => {
  it('scrolls the current page into view in the sidebar', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderAt('/admin/audit');
    const sidebar = screen.getByRole('navigation', { name: 'Staff' });
    const current = within(sidebar).getByRole('link', { name: 'Activity log' });
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.contexts).toContain(current);
  });

  it('shows a shadow at an edge with more links past it (a scroll cue), and can shrink to scroll', () => {
    renderAt('/admin');
    const sidebar = screen.getByRole('navigation', { name: 'Staff' });
    expect(sidebar.getAttribute('style')).toMatch(/local/);
    // The spacing itself is main's "staff sidebar fit" (#345): py-3, 40 px links.
    expect(sidebar).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'py-3');
  });
});

describe('StaffLayout — short screens (400% zoom, a phone on its side)', () => {
  it('lets the app bar and the tabs scroll with the page below 500 px of height', () => {
    renderAt('/admin');
    const phoneBar = document.querySelectorAll('header')[1];
    expect(phoneBar.className).toMatch(/\[@media\(max-height:500px\)\]:static/);
    expect(screen.getByRole('navigation', { name: 'Staff tabs' }).className).toMatch(
      /\[@media\(max-height:500px\)\]:static/,
    );
  });
});

describe('StaffLayout: the credit line every page ends with', () => {
  it('is the last thing in main, inside the page column', () => {
    renderAt('/admin');
    const main = screen.getByRole('main');
    const credit = document.querySelector<HTMLElement>('[data-site-credit]')!;
    expect(credit.textContent).toBe('Developed by the Centre for Learning Futures');
    expect(credit.closest('main')).toBe(main);
    expect(credit.parentElement!.className).toContain('max-w-6xl');
    expect(credit.parentElement!.lastElementChild).toBe(credit);
    // The page grows to fill the window, so a short page's credit sits at the bottom (30 Dec 2026).
    expect(credit.parentElement!.className).toContain('flex-col');
    expect(credit.previousElementSibling!.className).toContain('flex-1');
    expect(document.querySelectorAll('[data-site-credit]')).toHaveLength(1);
  });
});
