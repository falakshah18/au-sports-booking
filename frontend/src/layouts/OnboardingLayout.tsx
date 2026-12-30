import { ChevronLeft } from 'lucide-react';
import { Link, Outlet } from 'react-router';
import { useSession } from '@/auth/useSession';
import { SiteCredit } from '@/components/brand/SiteCredit';
import { Wordmark } from '@/components/brand/Wordmark';
import { ProgressBar } from '@/components/ui';
import { UserMenu } from './components/UserMenu';
import { useRouteHandle } from './routeHandle';

/**
 * The bar's logo: a picture of text, so drawn at its own 40px whatever the text size (WCAG 1.4.4
 * is about text), and allowed to shrink (keeping its shape, left-aligned) when large text leaves
 * less room on a narrow phone. `!`: Wordmark's own `h-10 shrink-0` would otherwise compete (cn
 * does not merge classes).
 */
const BAR_LOGO = 'h-[40px]! min-w-0 shrink! object-contain object-left';
/**
 * The page under the bar. Long words break rather than run off a narrow screen at large text (F-06:
 * "conditions" and "checking" in the page titles at 200% on a 320px phone); nothing changes where
 * a word fits. Its end keeps room for a toast while one shows (F-10).
 */
const MAIN =
  'mx-auto flex w-full max-w-xl flex-1 flex-col px-4 pt-6 pb-[max(2.5rem,var(--toast-space,0px))] break-words';

/**
 * Shell for sign-up steps and status pages (/onboarding/*, /pending, /rejected, /reverify,
 * /terms).
 * Red bar with the title ("Set up your account"), "Step X of Y", a gold progress bar and a back
 * button — all driven by the route `handle` ({ title, step, totalSteps, backTo }).
 */
export function OnboardingLayout() {
  const { appBarTitle, title, step, totalSteps, backTo } = useRouteHandle();
  const barTitle = appBarTitle ?? title ?? 'Set up your account';
  const { signOut } = useSession();
  const hasSteps = step !== undefined && totalSteps !== undefined;

  // Status pages (/pending, /rejected, /reverify — S04, S11, S13): wordmark + avatar menu
  // (name, email, Sign out). The steps keep the titled bar below. Both bars pad for the status
  // bar in the installed app (env(safe-area-inset-top)) and stop being sticky on screens under
  // 480px tall, where with the action bar they covered most of the page (raters, 22 Dec 2026).
  // At 200% text both stay inside the screen and grow taller instead of spilling (F-06, 25 Dec
  // 2026: the menu ended at 408px on a 393px phone): at least 56px tall; the logo is a picture,
  // drawn at its own 40px and made smaller (never wider than the room left) beside large text.
  // The page ends in room for a toast while one shows (F-10, layouts/useToastSpace.ts).
  if (!hasSteps && !backTo) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="on-dark sticky top-0 z-30 bg-au-red pt-[env(safe-area-inset-top)] text-white [@media(max-height:480px)]:static">
          <div className="mx-auto flex min-h-appbar max-w-xl items-center gap-3 px-4">
            <Wordmark className={BAR_LOGO} />
            <div className="ml-auto shrink-0">
              <UserMenu showName={false} />
            </div>
          </div>
        </header>
        <main id="main" className={MAIN}>
          <div className="w-full flex-1">
            <Outlet />
          </div>
          <SiteCredit />
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="on-dark sticky top-0 z-30 bg-au-red pt-[env(safe-area-inset-top)] text-white [@media(max-height:480px)]:static">
        {/* Large text: the title wraps instead of being cut, and "Step X of Y" or Sign out moves
            to a second row at the end rather than past the screen's edge (F-06). */}
        <div className="mx-auto flex min-h-appbar max-w-xl flex-wrap items-center gap-x-3 px-4">
          {backTo ? (
            <Link
              to={backTo}
              aria-label="Back"
              className="-ml-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-white/15"
            >
              <ChevronLeft aria-hidden="true" size={24} strokeWidth={2} />
            </Link>
          ) : (
            <Wordmark compact className="size-[32px]!" />
          )}
          <p className="min-w-0 flex-1 py-2 text-lg leading-6 font-semibold break-words">
            {barTitle}
          </p>
          {hasSteps ? (
            <span className="ms-auto shrink-0 text-[0.9375rem] font-semibold text-white/90">
              Step {step} of {totalSteps}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void signOut()}
              className="ms-auto -mr-2 min-h-11 shrink-0 rounded-lg px-3 text-[0.9375rem] font-semibold text-white/90 hover:bg-white/15 hover:text-white"
            >
              Sign out
            </button>
          )}
        </div>
        {hasSteps && (
          <ProgressBar
            value={step}
            max={totalSteps}
            label={`Step ${step} of ${totalSteps}`}
            tone="gold"
            size="sm"
            onDark
            className="[&>div]:rounded-none"
          />
        )}
      </header>
      <main id="main" className={MAIN}>
        <div className="w-full flex-1">
          <Outlet />
        </div>
        <SiteCredit />
      </main>
    </div>
  );
}
