import { Eye, LogOut } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router';
import { can } from '@/auth/permissions';
import { VIEW_ONLY_SHORT } from '@/auth/roles';
import { useSession } from '@/auth/useSession';
import { Wordmark } from '@/components/brand/Wordmark';
import { RoleTag } from '@/components/RoleTag';
import { useStaffHomeSummary } from '@/lib/api/queries';
import { isStaffRole, type StaffRole } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { BottomTabs } from './components/BottomTabs';
import { UserMenu } from './components/UserMenu';
import { useRouteHandle } from './routeHandle';
import {
  MOBILE_TABS,
  MORE_NAV,
  PRIMARY_NAV,
  STAFF_NAV,
  visibleNavItems,
  type StaffNavItem,
} from './staffNav';

/**
 * Staff shell (Super admin / Reception admin / View only).
 * Desktop (>=1024px): red top bar (wordmark | "Sports office" | gold role tag | avatar) and a
 * white 248px sidebar with role-filtered items; Help & Sign out pinned at the bottom.
 * Mobile: red app bar (wordmark "AU", page title, role tag) and role-specific bottom tabs.
 * Items a role can't use are hidden, not disabled.
 */
export function StaffLayout() {
  const { me, signOut } = useSession();
  const { title } = useRouteHandle();
  const role: StaffRole = me && isStaffRole(me.role) ? me.role : 'view_only';
  const canReviewIds = can(me, 'review_ids');
  const isViewOnly = role === 'view_only';

  const { data: summary } = useStaffHomeSummary({ enabled: canReviewIds });
  const idsWaiting = canReviewIds ? summary?.ids_waiting?.count : undefined;

  const primary = visibleNavItems(me, PRIMARY_NAV);
  const more = visibleNavItems(me, MORE_NAV);
  const tabs = visibleNavItems(me, MOBILE_TABS[role]).map((item) => ({
    to: item.to,
    label: item.tabLabel,
    icon: item.icon,
    end: item.end,
    badge: item.id === 'ids' ? idsWaiting : undefined,
  }));

  return (
    <div className="min-h-dvh">
      {/* Desktop top bar */}
      <header className="on-dark fixed inset-x-0 top-0 z-30 hidden h-16 bg-au-red text-white lg:block">
        <div className="flex h-full items-center gap-4 px-5">
          {/* min-h-11: a 44 px touch target (#92). aria-label is the only name: no double reading. */}
          <Link
            to="/admin"
            aria-label="AU Sports Booking home"
            className="inline-flex min-h-11 items-center rounded-md"
          >
            <Wordmark />
          </Link>
          <span aria-hidden="true" className="h-8 w-px bg-white/35" />
          <span className="text-lg font-semibold">Sports office</span>
          <div className="ml-auto flex items-center gap-3">
            <RoleTag role={role} variant="onDark" />
            <UserMenu showName={false} />
          </div>
        </div>
      </header>

      {/* Mobile app bar */}
      <header className="on-dark sticky top-0 z-30 bg-au-red text-white lg:hidden">
        <div className="flex h-appbar items-center gap-3 px-4">
          {/* At least a 44 px square (#92); only "AU" is drawn next to the page title. */}
          <Link
            to="/admin"
            aria-label="AU Sports Booking home"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md"
          >
            <Wordmark compact />
          </Link>
          <p className="min-w-0 flex-1 truncate text-lg font-semibold">
            {title ?? 'Sports office'}
          </p>
          <RoleTag role={role} variant="onDark" className="shrink-0" />
        </div>
      </header>

      {/* Desktop sidebar */}
      <aside
        aria-label="Sports office menu"
        className="fixed top-16 bottom-0 left-0 z-20 hidden w-sidebar flex-col border-r border-line bg-white lg:flex"
      >
        <nav aria-label="Staff" className="flex-1 overflow-y-auto px-3 py-4">
          <ul className="flex flex-col gap-0.5">
            {primary.map((item) => (
              <SidebarLink
                key={item.id}
                item={item}
                badge={item.id === 'ids' ? idsWaiting : undefined}
              />
            ))}
          </ul>
          {more.length > 0 && (
            <>
              <p
                id="staff-nav-more"
                className="px-3 pt-6 pb-1.5 text-xs font-bold tracking-wider text-slate uppercase"
              >
                More
              </p>
              <ul aria-labelledby="staff-nav-more" className="flex flex-col gap-0.5">
                {more.map((item) => (
                  <SidebarLink key={item.id} item={item} />
                ))}
              </ul>
            </>
          )}
        </nav>
        <div className="border-t border-line px-3 py-3">
          <ul className="flex flex-col gap-0.5">
            <SidebarLink item={STAFF_NAV.help} />
            <li>
              <button
                type="button"
                onClick={() => void signOut()}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 font-semibold text-slate hover:bg-offwhite hover:text-ink"
              >
                <LogOut aria-hidden="true" size={20} strokeWidth={2} />
                Sign out
              </button>
            </li>
          </ul>
        </div>
      </aside>

      <main
        id="main"
        className={cn(
          'px-4 pt-5 lg:pt-[calc(4rem+2rem)] lg:pr-8 lg:pb-12 lg:pl-[calc(var(--spacing-sidebar)+2rem)]',
          isViewOnly
            ? 'pb-[calc(var(--spacing-tabbar)+6.5rem)]'
            : 'pb-[calc(var(--spacing-tabbar)+2rem)]',
        )}
      >
        <div className="mx-auto max-w-7xl">
          <Outlet />
        </div>
      </main>

      {/* Mobile: View only banner above the tabs, then the tabs */}
      {isViewOnly && (
        // A labelled landmark, so this note isn't stray content outside every landmark.
        <aside
          aria-label="View only"
          className="fixed inset-x-3 bottom-[calc(var(--spacing-tabbar)+0.5rem+env(safe-area-inset-bottom))] z-30 flex items-start gap-3 rounded-xl bg-gold-tint px-4 py-3 text-[0.9375rem] text-ink shadow-sm lg:hidden"
        >
          <Eye aria-hidden="true" size={22} strokeWidth={2} className="shrink-0 text-gold-dark" />
          <p>{VIEW_ONLY_SHORT}</p>
        </aside>
      )}
      <BottomTabs tabs={tabs} label="Staff tabs" className="lg:hidden" />
    </div>
  );
}

function SidebarLink({ item, badge }: { item: StaffNavItem; badge?: number }) {
  const Icon = item.icon;
  return (
    <li>
      <NavLink
        to={item.to}
        end={item.end}
        className={({ isActive }) =>
          cn(
            'flex min-h-11 items-center gap-3 rounded-lg px-3 font-semibold transition-colors',
            isActive
              ? 'bg-au-red-tint text-au-red'
              : 'text-charcoal hover:bg-offwhite hover:text-ink',
          )
        }
      >
        <Icon aria-hidden="true" size={20} strokeWidth={2} />
        <span className="flex-1">
          {item.label}
          {badge !== undefined && badge > 0 && <span className="sr-only">, {badge} waiting</span>}
        </span>
        {badge !== undefined && badge > 0 && (
          <span
            aria-hidden="true"
            className="min-w-6 rounded-full bg-au-red px-1.5 text-center text-xs leading-5 font-bold text-white tabular-nums"
          >
            {badge}
          </span>
        )}
      </NavLink>
    </li>
  );
}
