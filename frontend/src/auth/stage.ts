import { isStaffRole, type Me } from '@/lib/api/types';

/**
 * Where a student is in their journey. Drives `RequireStudent` redirects.
 * - needs_onboarding: signed in, ID photos not submitted yet → /onboarding/photos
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
 * Whether the student must accept the current terms and conditions before they send ID photos:
 * `terms.must_accept` (ADR-014, decided 18 Dec 2026). The rules are part of the application, so
 * they come BEFORE the photos every time: on first sign-in, when sending new photos after a
 * rejection and at every renewal. Approval does not bring them back; they come back only when the
 * Super admin publishes new rules (a new version). The API refuses the upload (`403
 * TERMS_NOT_ACCEPTED`) until the student accepts (`POST /me/terms`).
 */
export function mustAcceptBeforePhotos(me: Me): boolean {
  return me.terms?.must_accept === true;
}

/**
 * What a user who agreed before must agree to again (22 Dec 2026): new rules, a new privacy notice
 * (`privacy_accepted_version` is not `privacy_current_version`, which includes never having
 * agreed to one), or both. Only meaningful while `terms.must_accept` is true.
 */
export type AgreementChange = 'rules' | 'privacy' | 'both';

export function agreementChange(terms: NonNullable<Me['terms']>): AgreementChange {
  const rules = terms.accepted_version !== terms.current_version;
  const privacy = terms.privacy_accepted_version !== terms.privacy_current_version;
  if (privacy && rules) return 'both';
  return privacy ? 'privacy' : 'rules';
}

/**
 * A student who must see the rules gate (`/terms`) first, wherever they open the app: a new
 * student, before they send their ID card photos (first sign-in), and an approved student after
 * the Super admin published new rules (the API refuses bookings until they accept). A rejected
 * or expired student is sent there when they go to send new photos (`mustAcceptBeforePhotos`),
 * and a waiting student is only offered it (`PendingPage` links to `/terms`): they keep their
 * place in the queue.
 */
export function owesTerms(me: Me): boolean {
  if (!mustAcceptBeforePhotos(me)) return false;
  const stage = studentStage(me);
  return stage === 'needs_onboarding' || stage === 'approved';
}

/**
 * Staff (Super admin or Admin) may book courts for themselves (ADR-017, 19 Dec 2026) when the
 * server says so (`can_book`: an @ahduni.edu.in account; never a personal-account Super admin).
 */
export function staffMayBook(me: Me): boolean {
  return isStaffRole(me.role) && me.can_book === true;
}

/**
 * Staff who book accept the same rules as students before their first booking and again when the
 * Super admin publishes new rules (`terms.must_accept`, ADR-017). It never blocks the staff pages.
 */
export function staffOwesTerms(me: Me): boolean {
  return staffMayBook(me) && me.terms?.must_accept === true;
}

/** The rules gate, with the page the student was on to go back to once they have agreed. */
export function termsPath(next?: string): string {
  return next ? `/terms?next=${encodeURIComponent(next)}` : '/terms';
}

/** Stages `RequireStudent` lets in when `allow` is not given. */
export const DEFAULT_STUDENT_STAGES: readonly StudentStage[] = ['approved'];

export const STAGE_HOME: Record<StudentStage, string> = {
  needs_onboarding: '/onboarding/photos',
  pending: '/pending',
  rejected: '/rejected',
  expired: '/reverify',
  approved: '/book',
};

/** The page a user should land on: /login, /admin, or the student's stage page. */
export function homePathFor(me: Me | null | undefined): string {
  if (!me) return '/login';
  if (isStaffRole(me.role)) return '/admin';
  if (owesTerms(me)) return termsPath();
  return STAGE_HOME[studentStage(me)];
}
