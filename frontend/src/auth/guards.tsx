import { useEffect, useEffectEvent } from 'react';
import { Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';
import { FullPageError } from '@/components/FullPageError';
import { NoAccess } from '@/components/NoAccess';
import { FullPageSpinner } from '@/components/ui';
import { isStaffRole } from '@/lib/api/types';
import { loginPathFor, safeNextPath } from './next';
import { can, type Permission } from './permissions';
import {
  DEFAULT_STUDENT_STAGES,
  homePathFor,
  maySendPhotos,
  mustAcceptBeforePhotos,
  owesTerms,
  STAGE_HOME,
  staffMayBook,
  staffOwesTerms,
  studentStage,
  termsPath,
  type StudentStage,
} from './stage';
import { useSession } from './useSession';

/** A guard's target: a path, or one worked out from the path (and query) being left. */
type RedirectTarget = string | ((from: string) => string);

/** "/onboarding/photos?x=1" → "/onboarding/photos" (a pathname never holds a "?"). */
const pathOnly = (from: string) => from.split('?')[0];

/**
 * `<Navigate replace>` for the guards, which goes again if its navigation is undone before it
 * lands (F-01, cross-browser QA 25 Dec 2026). A page the guard swaps for this can unmount with a
 * sheet open, and the sheet's history entry then comes off with a Back (useCloseOnBack). That
 * Back interrupted the redirect while the next page's code loaded, and left a blank screen on the
 * same URL: the session ended on Book a court with the confirm sheet open, and the page never
 * reached sign-in. While this is on screen the guard still sends the user away, so every Back or
 * Forward that lands here goes again, to the target for the address the browser is now on.
 */
function GuardRedirect({ to }: { to: RedirectTarget }) {
  const navigate = useNavigate();
  const location = useLocation();
  const target = typeof to === 'function' ? to(location.pathname + location.search) : to;
  useEffect(() => {
    void navigate(target, { replace: true });
  }, [navigate, target]);
  // popstate comes from the browser's history only, so the browser's address is the one to read
  // (React's location catches up a render later). Only a Back or Forward onto this same page: one
  // to another page is that page's business (a public one, or another guard, renders next).
  const goAgain = useEffectEvent(() => {
    if (window.location.pathname !== location.pathname) return;
    const from = window.location.pathname + window.location.search;
    void navigate(typeof to === 'function' ? to(from) : to, { replace: true });
  });
  useEffect(() => {
    const onPopState = () => goAgain();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  return null;
}

/** Shared handling of the loading / error / signed-out states. Returns null when signed in. */
function useSessionGate() {
  const session = useSession();
  if (session.status === 'loading')
    return { element: <FullPageSpinner label="Loading your account" /> };
  if (session.status === 'error') {
    return {
      element: <FullPageError error={session.error} onRetry={() => void session.refresh()} />,
    };
  }
  if (!session.me) {
    // Same URL as the session-expired redirect (useSessionEvents): when a 401 clears `me`, both
    // navigate at once, and whichever lands last must keep `next`.
    return { element: <GuardRedirect to={loginPathFor} /> };
  }
  return { me: session.me };
}

export interface RequireStudentProps {
  /**
   * Student stages allowed on this route (default: approved only). Any other stage is sent to
   * its own page: not onboarded → /onboarding/photos, PENDING → /pending, rejected → /rejected,
   * EXPIRED → /reverify, approved → /book. Staff are sent to /admin.
   */
  allow?: readonly StudentStage[];
  /**
   * The onboarding steps, which end in sending photos: a rejected student told to visit the
   * sports office (`rejection.allow_reupload` false, H16) goes back to /rejected, and a student
   * who has not accepted the current terms goes to the rules gate (/terms) first and comes back
   * here once they have (ADR-014: the rules come before the photos, every time).
   */
  sendsPhotos?: boolean;
  /** The terms page itself: a student who owes the terms is not sent away from it. */
  termsGate?: boolean;
  /**
   * Staff who may book (`can_book`, ADR-017) may open this route too: the booking pages (/book,
   * /my-bookings) and the rules gate (/terms). Staff who owe the rules are sent to /terms first
   * and come back here; staff who can't book (a personal-account Super admin) go to /admin. Every
   * other student page sends staff to /admin.
   */
  staffToo?: boolean;
}

export function RequireStudent({
  allow = DEFAULT_STUDENT_STAGES,
  sendsPhotos = false,
  termsGate = false,
  staffToo = false,
}: RequireStudentProps) {
  const gate = useSessionGate();
  if (!gate.me) return gate.element;
  if (isStaffRole(gate.me.role)) {
    if (!staffToo || !staffMayBook(gate.me)) return <GuardRedirect to="/admin" />;
    if (!termsGate && staffOwesTerms(gate.me)) return <GuardRedirect to={termsPath} />;
    return <Outlet />;
  }
  const stage = studentStage(gate.me);
  if (!allow.includes(stage)) return <GuardRedirect to={STAGE_HOME[stage]} />;
  if (sendsPhotos && !maySendPhotos(gate.me)) return <GuardRedirect to={STAGE_HOME[stage]} />;
  // The rules gate: they come before the photos (every upload, including a renewal) and, for an
  // approved student, when the Super admin publishes new rules.
  if (!termsGate && owesTerms(gate.me)) return <GuardRedirect to={termsPath()} />;
  if (sendsPhotos && mustAcceptBeforePhotos(gate.me)) {
    return <GuardRedirect to={(from) => termsPath(pathOnly(from))} />;
  }
  return <Outlet />;
}

export interface RequireStaffProps {
  /**
   * When given, staff without it see "You don't have access to this page" with a link to Home
   * (permissions.md §6). Students opening any /admin URL are sent to their own home (/book).
   */
  permission?: Permission;
}

export function RequireStaff({ permission }: RequireStaffProps) {
  const gate = useSessionGate();
  if (!gate.me) return gate.element;
  const { me } = gate;
  if (!isStaffRole(me.role)) return <GuardRedirect to={homePathFor(me)} />;
  if (permission && !can(me, permission)) return <NoAccess />;
  return <Outlet />;
}

/**
 * For /login: signed-in users go back to the page that sent them here (pages.md: "a signed-out
 * friend signs in first and comes back to the same link"; `?next=`, same-origin paths only), else
 * straight to their home page.
 * The usual guards still apply on that page.
 */
export function RedirectIfSignedIn() {
  const session = useSession();
  const [params] = useSearchParams();
  const next = params.get('next');
  if (session.status === 'loading') return <FullPageSpinner />;
  if (session.me) {
    return <GuardRedirect to={safeNextPath(next) ?? homePathFor(session.me)} />;
  }
  return <Outlet />;
}

/** `/` → the right home for whoever is signed in (or /login). */
export function RootRedirect() {
  const gate = useSessionGate();
  if (!gate.me) return gate.element;
  return <GuardRedirect to={homePathFor(gate.me)} />;
}
