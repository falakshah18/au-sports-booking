import '@fontsource/playfair-display/latin-400.css';
import { useRef } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { useSession } from '@/auth/useSession';
import { SiteCredit } from '@/components/brand/SiteCredit';
import { Wordmark } from '@/components/brand/Wordmark';
import { SurfaceContext } from '@/components/ui';
import { isStaffRole } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { BottomTabs } from './components/BottomTabs';
import { UserMenu } from './components/UserMenu';
import {
  STAFF_BOOKING_DESKTOP_LINKS,
  STAFF_BOOKING_TABS,
  STUDENT_DESKTOP_LINKS,
  STUDENT_TABS,
} from './studentNav';
import { usePublishedHeight } from './usePublishedHeight';

/**
 * Approved-student shell, also used by staff booking a court for themselves (ADR-017).
 * AU Native (handoff of 19 Dec 2026): white ground, and Banner / EmptyState / Skeleton take the
 * native look through SurfaceContext. Phones: no app bar for students, each page opens with its
 * own eyebrow and Playfair title; bottom tabs Book / My bookings / Profile.
 * Desktop (>=1024px): a white top bar with a 1px rule: the wordmark in Playfair AU Red, text links
 * (the current one AU Red with a 2px bar, like the bottom tabs) and the user menu.
 * Staff get "Sports office" (back to /admin) instead of Profile, which is a student page; students
 * never see a link to the staff pages.
 */
export function StudentLayout() {
  const barRef = useRef<HTMLElement>(null);
  usePublishedHeight(barRef, STUDENT_APPBAR_HEIGHT);
  const { me } = useSession();
  const staff = isStaffRole(me?.role);
  const desktopLinks = staff ? STAFF_BOOKING_DESKTOP_LINKS : STUDENT_DESKTOP_LINKS;
  const tabs = staff ? STAFF_BOOKING_TABS : STUDENT_TABS;
  return (
    <SurfaceContext.Provider value="native">
      <div className="student-shell flex min-h-dvh flex-col">
        {/* Its height is published for the page's scroll padding (STUDENT_APPBAR_HEIGHT). */}
        <header
          ref={barRef}
          className={cn(
            'sticky top-0 z-30 border-b border-line bg-paper pt-[env(safe-area-inset-top)]',
            // Students on phones: the page itself carries the title (AU Native); staff keep the
            // bar on every width, it holds their account menu.
            !staff && 'hidden lg:block',
          )}
        >
          {/* At 200% text it stays inside the screen and grows taller (F-06, 25 Dec 2026: 432px on
              a 393px phone): the logo is a picture, drawn at its own 40px and made smaller beside
              large text. */}
          <div className="mx-auto flex min-h-appbar min-w-0 max-w-6xl items-center gap-6 px-4 lg:min-h-16 lg:gap-8 lg:px-6 xl:max-w-7xl">
            {/* min-h-11: a 44 px touch target (#92). aria-label is the only name: no double reading. */}
            <Link
              to="/book"
              aria-label="Ahmedabad University Sports Booking home"
              className="inline-flex min-h-11 min-w-0 shrink items-center rounded-au"
            >
              <Wordmark
                look="display"
                className="h-[40px]! min-w-0 shrink! object-contain object-left"
              />
            </Link>
            <nav aria-label="Main" className="hidden self-stretch lg:block">
              <ul className="flex h-full items-stretch gap-7">
                {desktopLinks.map(({ to, label }) => (
                  <li key={to} className="flex">
                    <NavLink
                      to={to}
                      className={({ isActive }) =>
                        cn(
                          'relative flex items-center rounded-au text-[0.9375rem] transition-colors',
                          isActive
                            ? 'font-semibold text-au-red after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-au-red after:content-[""]'
                            : 'text-slate hover:text-ink',
                        )
                      }
                    >
                      {label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="ml-auto flex shrink-0 items-center">
              {/* Staff: the account menu (name, email, Sign out) on every width; no student Profile. */}
              <div className={staff ? 'min-w-0' : 'hidden min-w-0 lg:block'}>
                <UserMenu
                  tone="light"
                  profileTo={staff ? undefined : '/profile'}
                  showName={!staff}
                />
              </div>
            </div>
          </div>
        </header>

        <main
          id="main"
          className={cn(
            // Bottom: the tab bar, the home indicator under it (raters, 22 Dec 2026) and 2rem, or
            // the install card's or a toast's space while one shows (features/install,
            // useToastSpace), whichever is more. Wider on big screens so the board shows more
            // hours (desktop D01).
            'mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 pb-[max(calc(var(--spacing-tabbar)+env(safe-area-inset-bottom)+2rem),var(--install-card-space,0px),var(--toast-space,0px))] lg:px-6 lg:pt-10 lg:pb-[max(4rem,var(--toast-space,0px))] xl:max-w-7xl',
            // Phones: the same space above every page's first line (Book's eyebrow, the titles of
            // My bookings and Profile), and clear of the status bar in the installed app.
            staff ? 'pt-5' : 'pt-[max(1.75rem,calc(env(safe-area-inset-top)+0.75rem))]',
          )}
        >
          {/* The page grows to fill the window, so on a short page the credit sits at the bottom of
              the screen instead of under the content halfway down (30 Dec 2026). */}
          <div className="w-full flex-1">
            <Outlet />
          </div>
          <SiteCredit />
        </main>

        <BottomTabs tabs={tabs} className="lg:hidden" />
      </div>
    </SurfaceContext.Provider>
  );
}

/**
 * The bar's real height, on <html> while it is drawn (staff on every width, students from lg):
 * taller than 56 px with large text (F-06: 89 px at 200% on a 390 px phone). index.css keeps the
 * page's scroll padding under it, so keyboard focus never lands under the bar (QA 26 Dec 2026,
 * round 4: the padding assumed 56 px and a focused control's ring sat under the 89 px bar).
 */
export const STUDENT_APPBAR_HEIGHT = '--student-appbar-height';
