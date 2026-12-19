import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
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

/** Shared handling of the loading / error / signed-out states. Returns null when signed in. */
function useSessionGate() {
  const session = useSession();
  const location = useLocation();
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
    const from = location.pathname + location.search;
    return {
      element: <Navigate to={loginPathFor(from)} replace />,
    };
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
  const location = useLocation();
  if (!gate.me) return gate.element;
  if (isStaffRole(gate.me.role)) {
    if (!staffToo || !staffMayBook(gate.me)) return <Navigate to="/admin" replace />;
    if (!termsGate && staffOwesTerms(gate.me)) {
      return <Navigate to={termsPath(location.pathname + location.search)} replace />;
    }
    return <Outlet />;
  }
  const stage = studentStage(gate.me);
  if (!allow.includes(stage)) return <Navigate to={STAGE_HOME[stage]} replace />;
  if (sendsPhotos && !maySendPhotos(gate.me)) return <Navigate to={STAGE_HOME[stage]} replace />;
  // The rules gate: they come before the photos (every upload, including a renewal) and, for an
  // approved student, when the Super admin publishes new rules.
  if (!termsGate && owesTerms(gate.me)) return <Navigate to={termsPath()} replace />;
  if (sendsPhotos && mustAcceptBeforePhotos(gate.me)) {
    return <Navigate to={termsPath(location.pathname)} replace />;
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
  if (!isStaffRole(me.role)) return <Navigate to={homePathFor(me)} replace />;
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
    return <Navigate to={safeNextPath(next) ?? homePathFor(session.me)} replace />;
  }
  return <Outlet />;
}

/** `/` → the right home for whoever is signed in (or /login). */
export function RootRedirect() {
  const gate = useSessionGate();
  if (!gate.me) return gate.element;
  return <Navigate to={homePathFor(gate.me)} replace />;
}
