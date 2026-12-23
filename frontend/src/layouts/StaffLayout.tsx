import '@fontsource/playfair-display/latin-400.css';
import { LogOut } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router';
import { can } from '@/auth/permissions';
import { useSession } from '@/auth/useSession';
import { Wordmark } from '@/components/brand/Wordmark';
import { RoleTag } from '@/components/RoleTag';
import { SurfaceContext } from '@/components/ui';
import { useStaffHomeSummary } from '@/lib/api/queries';
import { isStaffRole, type StaffRole } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { BottomTabs } from './components/BottomTabs';
import { UserMenu } from './components/UserMenu';
import { useRouteHandle } from './routeHandle';
import {
  BOOKING_NAV,
  MOBILE_TABS,
  MORE_NAV,
  PRIMARY_NAV,
  visibleNavItems,
  type StaffNavItem,
} from './staffNav';

/**
 * Staff shell (Super admin / Admin), in the student panel's AU Native look: warm paper ground,
 * 6px corners, Playfair titles, AU Red only for what is current or needs action.
 * Desktop (>=1024px): the AU Red top bar (wordmark | "Sports Office" | role tag | avatar)
 * and a paper sidebar with role-filtered items; the current one is white with an AU Red bar.
 * Phones: an AU Red app bar (the University's mark, the page title, role tag) and role-specific
 * bottom tabs. Items a role can't use are hidden, not disabled. Staff who can book (`can_book`,
 * ADR-017) also get "Book a court" and "My bookings", which open the student booking pages.
 */
export function StaffLayout() {
  const { me, signOut } = useSession();
  const { title } = useRouteHandle();
  const role: StaffRole = me && isStaffRole(me.role) ? me.role : 'admin';
  const canReviewIds = can(me, 'review_ids');

  const { data: summary } = useStaffHomeSummary({ enabled: canReviewIds });
  const idsWaiting = canReviewIds ? summary?.ids_waiting?.count : undefined;

  const primary = visibleNavItems(me, PRIMARY_NAV);
  const more = visibleNavItems(me, MORE_NAV);
  const booking = visibleNavItems(me, BOOKING_NAV);
  const tabs = visibleNavItems(me, MOBILE_TABS[role]).map((item) => ({
    to: item.to,
    label: item.tabLabel,
    icon: item.icon,
    end: item.end,
    badge: item.id === 'ids' ? idsWaiting : undefined,
  }));

  return (
    <SurfaceContext.Provider value="native">
      <div className="staff-shell min-h-dvh">
        {/* Desktop top bar: AU Red, as the staff panel has always had it. */}
        <header className="on-dark fixed inset-x-0 top-0 z-30 hidden h-16 bg-au-red text-white lg:block">
          <div className="flex h-full min-w-0 items-center gap-4 px-6">
            {/* min-h-11: a 44 px touch target (#92). aria-label is the only name: no double reading. */}
            <Link
              to="/admin"
              aria-label="Ahmedabad University Sports Booking home"
              className="inline-flex min-h-11 items-center rounded-au"
            >
              <Wordmark />
            </Link>
            <span aria-hidden="true" className="h-8 w-px bg-white/35" />
            <span className="text-lg font-semibold">Sports Office</span>
            <div className="ml-auto flex min-w-0 items-center gap-3">
              <RoleTag role={role} variant="onDark" />
              <UserMenu showName={false} />
            </div>
          </div>
        </header>

        {/* Phone app bar: AU Red, the page title beside the University's mark. */}
        <header className="on-dark sticky top-0 z-30 bg-au-red pt-[env(safe-area-inset-top)] text-white lg:hidden">
          <div className="flex h-appbar items-center gap-3 px-4">
            {/* At least a 44 px square (#92); only the mark is drawn next to the page title. */}
            <Link
              to="/admin"
              aria-label="Ahmedabad University Sports Booking home"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-au"
            >
              <Wordmark compact />
            </Link>
            <p className="min-w-0 flex-1 truncate text-lg font-semibold">
              {title ?? 'Sports Office'}
            </p>
            <RoleTag role={role} variant="onDark" className="shrink-0" />
          </div>
        </header>

        {/* Desktop sidebar */}
        <aside
          aria-label="Sports office menu"
          className="fixed top-16 bottom-0 left-0 z-20 hidden w-sidebar flex-col border-r border-line bg-paper lg:flex"
        >
          <nav aria-label="Staff" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            <ul className="flex flex-col gap-0.5">
              {primary.map((item) => (
                <SidebarLink
                  key={item.id}
                  item={item}
                  badge={item.id === 'ids' ? idsWaiting : undefined}
                />
              ))}
            </ul>
            {booking.length > 0 && (
              <>
                <p id="staff-nav-booking" className={GROUP_LABEL}>
                  Your bookings
                </p>
                <ul aria-labelledby="staff-nav-booking" className="flex flex-col gap-0.5">
                  {booking.map((item) => (
                    <SidebarLink key={item.id} item={item} />
                  ))}
                </ul>
              </>
            )}
            {more.length > 0 && (
              <>
                <p id="staff-nav-more" className={GROUP_LABEL}>
                  Manage
                </p>
                <ul aria-labelledby="staff-nav-more" className="flex flex-col gap-0.5">
                  {more.map((item) => (
                    <SidebarLink key={item.id} item={item} />
                  ))}
                </ul>
              </>
            )}
          </nav>
          <div className="border-t border-line px-3 py-2">
            <button
              type="button"
              onClick={() => void signOut()}
              className="flex min-h-11 w-full items-center gap-3 rounded-au px-3 text-[0.9375rem] text-slate hover:bg-white hover:text-au-red"
            >
              <LogOut aria-hidden="true" size={19} strokeWidth={1.75} />
              Sign out
            </button>
          </div>
        </aside>

        <main
          id="main"
          className={cn(
            'px-5 pt-6 pb-[calc(var(--spacing-tabbar)+2rem)] lg:pt-[calc(4rem+2.5rem)] lg:pr-10 lg:pb-16 lg:pl-[calc(var(--spacing-sidebar)+2.5rem)]',
          )}
        >
          <div className="mx-auto max-w-6xl">
            <Outlet />
          </div>
        </main>

        <BottomTabs tabs={tabs} label="Staff tabs" className="lg:hidden" />
      </div>
    </SurfaceContext.Provider>
  );
}

/** Sidebar group heading: plain sentence case, quiet (no tracked capitals). */
const GROUP_LABEL = 'px-3 pt-4 pb-1.5 text-[0.8125rem] font-semibold text-slate';

function SidebarLink({ item, badge }: { item: StaffNavItem; badge?: number }) {
  const Icon = item.icon;
  return (
    <li>
      <NavLink
        to={item.to}
        end={item.end}
        className={({ isActive }) =>
          cn(
            'relative flex min-h-10 items-center gap-3 rounded-au px-3 text-[0.9375rem] transition-colors',
            isActive
              ? 'bg-white font-semibold text-au-red shadow-[inset_0_0_0_1px_var(--color-line)] before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-au-red before:content-[""]'
              : 'text-charcoal hover:bg-white hover:text-ink',
          )
        }
      >
        <Icon aria-hidden="true" size={19} strokeWidth={1.75} />
        <span className="flex-1">
          {item.label}
          {badge !== undefined && badge > 0 && <span className="sr-only">, {badge} waiting</span>}
        </span>
        {badge !== undefined && badge > 0 && (
          <span
            aria-hidden="true"
            className="min-w-6 rounded-au bg-au-red px-1.5 text-center text-xs leading-5 font-semibold text-white tabular-nums"
          >
            {badge}
          </span>
        )}
      </NavLink>
    </li>
  );
}
