import { isStaffRole, type Me } from '@/lib/api/types';

/**
 * Where a student is in their journey. Drives `RequireStudent` redirects.
 * - needs_onboarding: signed in, details/photos not submitted yet → /onboarding/details
 * - pending: waiting for an ID check → /pending
 * - rejected: photos not accepted (REVOKED) → /rejected
 * - expired: access ended (EXPIRED) → /reverify
 * - approved: can book → /book
 */
export type StudentStage = 'needs_onboarding' | 'pending' | 'rejected' | 'expired' | 'approved';

export function studentStage(me: Me): StudentStage {
  if (!me.onboarding_complete) return 'needs_onboarding';
  switch (me.verification_status) {
    case 'APPROVED':
      return 'approved';
    case 'REVOKED':
      return 'rejected';
    case 'EXPIRED':
      return 'expired';
    case 'PENDING':
    default:
      return 'pending';
  }
}

/**
 * False only for a rejected student whom staff told to visit the sports office instead of sending
 * new photos (`rejection.allow_reupload`, decision H16): the API refuses their upload, so the
 * onboarding steps send them back to /rejected.
 */
export function maySendPhotos(me: Me): boolean {
  return !(me.verification_status === 'REVOKED' && me.rejection?.allow_reupload === false);
}

/**
 * A student who owes an acceptance of the current terms (`terms.must_accept`) and must see the
 * rules gate (`/terms`) first (#86, decided 14 Dec 2026): a new student, before they send their
 * details and ID card, or an approved student after a renewal at the desk (decision R6) or a new
 * version. The API refuses bookings until they accept (`POST /me/terms`). Rejected and expired
 * students keep ticking the terms on the photos step; a waiting student: `waitingOwesTerms`.
 */
export function owesTerms(me: Me): boolean {
  if (me.terms?.must_accept !== true) return false;
  if (me.verification_status === 'APPROVED') return true;
  // Not an EXPIRED student whose photos were deleted (onboarding incomplete again): the API asks
  // them on the photos step at every renewal, and `POST /me/terms` never clears it for them.
  return studentStage(me) === 'needs_onboarding' && me.verification_status !== 'EXPIRED';
}

/**
 * A student waiting for their ID check who owes the current terms (new rules were published after
 * they sent). Decided 16 Dec 2026 (#86): they only agree on `/terms` (`POST /me/terms`), with no
 * new details or photos, and keep their place in the queue. Not forced like `owesTerms`: /pending
 * links to /terms, and staff approve them once they have agreed.
 */
export function waitingOwesTerms(me: Me): boolean {
  return studentStage(me) === 'pending' && me.terms?.must_accept === true;
}

/** Stages `RequireStudent` lets in when `allow` is not given. */
export const DEFAULT_STUDENT_STAGES: readonly StudentStage[] = ['approved'];

export const STAGE_HOME: Record<StudentStage, string> = {
  needs_onboarding: '/onboarding/details',
  pending: '/pending',
  rejected: '/rejected',
  expired: '/reverify',
  approved: '/book',
};

/** The page a user should land on: /login, /admin, or the student's stage page. */
export function homePathFor(me: Me | null | undefined): string {
  if (!me) return '/login';
  if (isStaffRole(me.role)) return '/admin';
  return STAGE_HOME[studentStage(me)];
}
