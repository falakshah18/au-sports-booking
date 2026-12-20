import { Link, NavLink, Outlet } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Wordmark } from '@/components/brand/Wordmark';
import { Avatar } from '@/components/ui';
import { isStaffRole } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { initialsOf } from '@/lib/initials';
import { BottomTabs } from './components/BottomTabs';
import { UserMenu } from './components/UserMenu';
import {
  STAFF_BOOKING_DESKTOP_LINKS,
  STAFF_BOOKING_TABS,
  STUDENT_DESKTOP_LINKS,
  STUDENT_TABS,
} from './studentNav';

/**
 * Approved-student shell, also used by staff booking a court for themselves (ADR-017).
 * AU Native (handoff of 19 Dec 2026): white ground. Phones: no app bar for students, each page
 * opens with its own eyebrow and Playfair title; bottom tabs Book / My bookings / Profile.
 * Desktop (>=1024px): red top bar with wordmark, nav links and the user menu; centred content.
 * Staff get "Sports office" (back to /admin) instead of Profile, which is a student page; students
 * never see a link to the staff pages.
 */
export function StudentLayout() {
  const { me } = useSession();
  const staff = isStaffRole(me?.role);
  const desktopLinks = staff ? STAFF_BOOKING_DESKTOP_LINKS : STUDENT_DESKTOP_LINKS;
  const tabs = staff ? STAFF_BOOKING_TABS : STUDENT_TABS;
  return (
    <div className="student-shell flex min-h-dvh flex-col">
      <header
        className={cn(
          'on-dark sticky top-0 z-30 bg-au-red text-white',
          // Students on phones: the page itself carries the title (AU Native); staff keep the bar
          // on every width, it holds their account menu.
          !staff && 'hidden lg:block',
        )}
      >
        <div className="mx-auto flex h-appbar max-w-6xl items-center gap-5 px-4 lg:h-[72px] lg:px-6">
          {/* min-h-11: a 44 px touch target (#92). aria-label is the only name: no double reading. */}
          <Link
            to="/book"
            aria-label="AU Sports Booking home"
            className="inline-flex min-h-11 shrink-0 items-center rounded-md"
          >
            <Wordmark />
          </Link>
          <span aria-hidden="true" className="hidden h-8 w-px bg-white/30 lg:block" />
          <nav aria-label="Main" className="hidden lg:block">
            <ul className="flex items-center gap-2">
              {desktopLinks.map(({ to, label, icon: Icon }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    className={({ isActive }) =>
                      cn(
                        'flex min-h-11 items-center gap-2 rounded-lg px-3.5 font-semibold transition-colors',
                        isActive
                          ? 'bg-white/15 text-white'
                          : 'text-white/85 hover:bg-white/10 hover:text-white',
                      )
                    }
                  >
                    <Icon aria-hidden="true" size={20} strokeWidth={2} />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="ml-auto flex items-center">
            {me && !staff && (
              <Link
                to="/profile"
                aria-label={`Profile, ${initialsOf(me.full_name)}`}
                className="inline-flex size-11 items-center justify-center rounded-full lg:hidden"
              >
                <Avatar name={me.full_name} tone="onDark" />
              </Link>
            )}
            {/* Staff: the account menu (name, email, Sign out) on every width; no student Profile. */}
            <div className={staff ? undefined : 'hidden lg:block'}>
              <UserMenu profileTo={staff ? undefined : '/profile'} showName={!staff} />
            </div>
          </div>
        </div>
      </header>

      <main
        id="main"
        className={cn(
          'mx-auto w-full max-w-6xl flex-1 px-5 pb-[calc(var(--spacing-tabbar)+2rem)] lg:px-6 lg:pt-8 lg:pb-12',
          staff ? 'pt-5' : 'pt-[max(1.5rem,env(safe-area-inset-top))]',
        )}
      >
        <Outlet />
      </main>

      <BottomTabs tabs={tabs} className="lg:hidden" />
    </div>
  );
}
