import '@fontsource/playfair-display/latin-400.css';
import { LogOut } from 'lucide-react';
import { useEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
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
  const { pathname } = useLocation();
  const sidebarRef = useRef<HTMLElement>(null);
  const phoneBarRef = useRef<HTMLElement>(null);
  usePublishedHeight(phoneBarRef, STAFF_APPBAR_HEIGHT);
  // The sidebar scrolls when it is taller than the screen (1280x800, landscape tablets): keep the
  // current page in view there (super admin raters, 22 Dec 2026: "Activity log" sat hidden).
  useEffect(() => {
    sidebarRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [pathname]);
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
    // "More" stays the current tab on the pages it lists (History, Activity log…).
    match: item.id === 'more' ? [...more, ...booking].map((page) => page.to) : undefined,
  }));

  return (
    <SurfaceContext.Provider value="native">
      {/* data-staff-shell: on a short screen this shell's tabs and decision bars join the page,
          so index.css drops the toasts' lift (student tabs stay fixed and keep it). */}
      <div data-staff-shell="" className="staff-shell min-h-dvh">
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
        {/* On a short screen (a phone on its side, 400% zoom) the app bar and the tabs scroll with
            the page instead of taking most of it (raters, 22 Dec 2026: 198 of 256 px). */}
        {/* A size container: whether the title fits beside the mark and the role tag depends on
            the room in rem, which large text shrinks (media queries do not see the text size).
            Its height is published for what sticks under it (STAFF_APPBAR_HEIGHT). */}
        <header
          ref={phoneBarRef}
          className="@container on-dark sticky top-0 z-30 bg-au-red pt-[env(safe-area-inset-top)] text-white lg:hidden [@media(max-height:500px)]:static"
        >
          {/* Side padding grows to the safe area of a phone held sideways (the notch side). */}
          {/* At least 56px; taller with large text, so nothing sticks out of it (F-06). */}
          <div className="flex min-h-appbar flex-wrap items-center gap-x-3 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]">
            {/* At least a 44 px square (#92): 2.75rem, so 88 px at 200% text, with only the mark
                (2rem) in it. The link, not the mark, sets the room left for the title (OWN_ROW). */}
            <Link
              to="/admin"
              aria-label="Ahmedabad University Sports Booking home"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-au"
            >
              <Wordmark compact />
            </Link>
            {/* The title wraps instead of being cut off; with less than 8rem left beside the mark
                and the role tag it takes a row of its own under them (200% text on a 393 px
                phone: one letter and "…", QA 25 Dec 2026 round 2). */}
            <p className={cn('min-w-0 flex-1 text-lg font-semibold break-words', OWN_ROW[role])}>
              {title ?? 'Sports Office'}
            </p>
            {/* Below 360 px the page title needs the room ("To…" at 130% text); the role shows
                on More. So it does where the tag cannot sit beside the mark (ROLE_FITS: 200% text
                on a 360 to 374 px phone put it on a row of its own and the title on a third,
                QA 26 Dec 2026 round 3). */}
            <RoleTag
              role={role}
              variant="onDark"
              className={cn('shrink-0 max-[359px]:hidden', ROLE_FITS[role], ROLE_FIRST_ROW[role])}
            />
          </div>
        </header>

        {/* Desktop sidebar */}
        <aside
          aria-label="Sports office menu"
          className="fixed top-16 bottom-0 left-0 z-20 hidden w-sidebar flex-col border-r border-line bg-paper lg:flex"
        >
          <nav
            ref={sidebarRef}
            aria-label="Staff"
            // A shadow at an edge with more links past it (the scroll cue).
            className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
            style={SCROLL_SHADOWS}
          >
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
            // Side padding grows to the safe area of a phone held sideways (notch, rounded corners).
            // Bottom: the tabs and 2rem, or the install card's or a toast's space while one shows
            // (features/install, useToastSpace), whichever is more. On a short phone screen the
            // tabs scroll with the page, so only 2rem; a short desktop window keeps the desktop's
            // padding (max-lg).
            'pt-6 pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(calc(var(--spacing-tabbar)+env(safe-area-inset-bottom)+2rem),var(--install-card-space,0px),var(--toast-space,0px))] pl-[max(1.25rem,env(safe-area-inset-left))] max-lg:[@media(max-height:500px)]:pb-[max(2rem,var(--install-card-space,0px),var(--toast-space,0px))] lg:pt-[calc(4rem+2.5rem)] lg:pr-10 lg:pb-[max(4rem,var(--toast-space,0px))] lg:pl-[calc(var(--spacing-sidebar)+2.5rem)]',
          )}
        >
          <div className="mx-auto max-w-6xl">
            <Outlet />
          </div>
        </main>

        <BottomTabs
          tabs={tabs}
          label="Staff tabs"
          className="lg:hidden [@media(max-height:500px)]:static"
        />
      </div>
    </SurfaceContext.Provider>
  );
}

/**
 * The staff phone bar's real height, on <html> while it is drawn (phones and tablets): at least
 * 56 px (`--spacing-appbar`), taller with large text (F-06) or a title on two rows. What sticks
 * under the bar (History's column names, the page's scroll padding) stays under it with this
 * (QA 25 Dec 2026, round 2: the 88 px bar at 200% text covered History's column names).
 */
export const STAFF_APPBAR_HEIGHT = '--staff-appbar-height';

/** Keeps `name` on <html> at the element's height while it is drawn; removed otherwise. */
function usePublishedHeight(ref: RefObject<HTMLElement | null>, name: string) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) root.style.setProperty(name, `${height}px`);
      else root.style.removeProperty(name);
    };
    publish();
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null;
    resizes?.observe(element);
    // Across lg the bar is hidden or shown (no size of its own to report while hidden).
    window.addEventListener('resize', publish);
    return () => {
      resizes?.disconnect();
      window.removeEventListener('resize', publish);
      root.style.removeProperty(name);
    };
  }, [ref, name]);
}

/*
 * The phone bar's title takes a row of its own, under the mark and the role tag, when less than
 * 8rem would be left for it: the side padding (1rem each), the 2.75rem home link, the gaps
 * (0.75rem) and the role tag ("Super admin" 6.7rem, "Admin" 4.5rem, measured at normal text)
 * leave 8rem from 21rem and 18.75rem. Under 360 px the role tag is hidden: 13.5rem. In rem, so
 * large text counts.
 */
const OWN_ROW: Record<StaffRole, string> = {
  super_admin:
    '@max-[13.5rem]:order-last @max-[13.5rem]:basis-full @max-[13.5rem]:pb-2 min-[360px]:@max-[21rem]:order-last min-[360px]:@max-[21rem]:basis-full min-[360px]:@max-[21rem]:pb-2',
  admin:
    '@max-[13.5rem]:order-last @max-[13.5rem]:basis-full @max-[13.5rem]:pb-2 min-[360px]:@max-[18.75rem]:order-last min-[360px]:@max-[18.75rem]:basis-full min-[360px]:@max-[18.75rem]:pb-2',
};
/**
 * The role tag is hidden where even the first row cannot hold it beside the mark: the side padding,
 * the home link, one gap and the tag ("Super admin" 6.2rem at 200% text to 6.7rem at normal text,
 * its icon is a fixed 14 px; "Admin" about 4.5rem) need 11.75rem and 10rem.
 */
const ROLE_FITS: Record<StaffRole, string> = {
  super_admin: '@max-[11.75rem]:hidden',
  admin: '@max-[10rem]:hidden',
};
/** ...and the role tag then ends the first row. */
const ROLE_FIRST_ROW: Record<StaffRole, string> = {
  super_admin: 'min-[360px]:@max-[21rem]:ml-auto',
  admin: 'min-[360px]:@max-[18.75rem]:ml-auto',
};

/** Sidebar group heading: plain sentence case, quiet (no tracked capitals). */
const GROUP_LABEL = 'px-3 pt-4 pb-1.5 text-[0.8125rem] font-semibold text-slate';

/**
 * Scroll shadows, CSS only: paper-coloured covers scroll with the links ("local") and hide a soft
 * shadow pinned to each edge ("scroll"), so a shadow shows only where more links lie past the
 * edge: the cue the sidebar lacked at 1280x800 (super admin raters, 22 Dec 2026).
 */
const SCROLL_SHADOWS: CSSProperties = {
  background: [
    'linear-gradient(var(--color-paper) 30%, transparent) center top / 100% 2.5rem no-repeat local',
    'linear-gradient(transparent, var(--color-paper) 70%) center bottom / 100% 2.5rem no-repeat local',
    'radial-gradient(farthest-side at 50% 0, rgb(0 0 0 / 0.16), transparent) center top / 100% 0.75rem no-repeat scroll',
    'radial-gradient(farthest-side at 50% 100%, rgb(0 0 0 / 0.16), transparent) center bottom / 100% 0.75rem no-repeat scroll',
  ].join(', '),
};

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
              ? 'bg-white font-semibold text-au-red shadow-[inset_0_0_0_1px_var(--color-line)] before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-au-red before:content-[""] forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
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
