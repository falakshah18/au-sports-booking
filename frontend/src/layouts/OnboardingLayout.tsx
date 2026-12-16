import { ChevronLeft } from 'lucide-react';
import { Link, Outlet } from 'react-router';
import { owesTerms } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { Logo } from '@/components/brand/Logo';
import { ProgressBar } from '@/components/ui';
import { UserMenu } from './components/UserMenu';
import { useRouteHandle } from './routeHandle';

/**
 * Shell for sign-up steps and status pages (/onboarding/*, /pending, /rejected, /reverify).
 * Red bar with the title ("Set up your account"), "Step X of Y", a gold progress bar and a back
 * button — all driven by the route `handle` ({ title, step, totalSteps, backTo }).
 */
export function OnboardingLayout() {
  const { appBarTitle, title, step, totalSteps, backTo } = useRouteHandle();
  const barTitle = appBarTitle ?? title ?? 'Set up your account';
  const { me, signOut } = useSession();
  const hasSteps = step !== undefined && totalSteps !== undefined;
  // On the rules gate (/terms while `owesTerms`) every other page sends the student back to it, so
  // its Back arrow would go nowhere: show the logo instead (Sign out stays).
  const backLink = backTo && !(me && owesTerms(me)) ? backTo : undefined;

  // Status pages (/pending, /rejected, /reverify — S04, S11, S13): white AU logo + avatar menu
  // (name, email, Sign out). The steps keep the titled bar below.
  if (!hasSteps && !backTo) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="on-dark sticky top-0 z-30 bg-au-red text-white">
          <div className="mx-auto flex h-appbar max-w-xl items-center gap-3 px-4">
            <Logo variant="horizontal" tone="white" height={41} />
            <div className="ml-auto">
              <UserMenu showName={false} />
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-xl flex-1 px-4 pt-6 pb-10">
          <Outlet />
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="on-dark sticky top-0 z-30 bg-au-red text-white">
        <div className="mx-auto flex h-appbar max-w-xl items-center gap-3 px-4">
          {backLink ? (
            <Link
              to={backLink}
              aria-label="Back"
              className="-ml-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-white/15"
            >
              <ChevronLeft aria-hidden="true" size={24} strokeWidth={2} />
            </Link>
          ) : (
            <Logo variant="mark" tone="white" height={32} />
          )}
          <p className="min-w-0 flex-1 truncate text-lg font-semibold">{barTitle}</p>
          {hasSteps ? (
            <span className="shrink-0 text-[0.9375rem] font-semibold text-white/90">
              Step {step} of {totalSteps}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void signOut()}
              className="-mr-2 min-h-11 shrink-0 rounded-lg px-3 text-[0.9375rem] font-semibold text-white/90 hover:bg-white/15 hover:text-white"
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
      <main id="main" className="mx-auto w-full max-w-xl flex-1 px-4 pt-6 pb-10">
        <Outlet />
      </main>
    </div>
  );
}
