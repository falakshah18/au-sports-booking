import { isStaffRole, type Me } from '@/lib/api/types';

/**
 * Where a student is in their journey. Drives `RequireStudent` redirects.
 * - needs_onboarding: signed in, ID photos not submitted yet → /onboarding/photos
 * - pending: waiting for an ID check → /pending
 * - rejected: photos not accepted (REVOKED) → /rejected
 * - expired: access ended (EXPIRED) → /reverify
 * - needs_terms: approved or renewed, terms and conditions not accepted yet → /terms
 * - approved: can book → /book
 */
export type StudentStage =
  'needs_onboarding' | 'pending' | 'rejected' | 'expired' | 'needs_terms' | 'approved';

export function studentStage(me: Me): StudentStage {
  if (!me.onboarding_complete) return 'needs_onboarding';
  switch (me.verification_status) {
    case 'APPROVED':
      // The terms appear every time the ID is approved or renewed (Dec 14 feedback).
      return me.must_accept_terms ? 'needs_terms' : 'approved';
    case 'REVOKED':
      return 'rejected';
    case 'EXPIRED':
      return 'expired';
    case 'PENDING':
    default:
      return 'pending';
  }
}

export const STAGE_HOME: Record<StudentStage, string> = {
  needs_onboarding: '/onboarding/photos',
  pending: '/pending',
  rejected: '/rejected',
  expired: '/reverify',
  needs_terms: '/terms',
  approved: '/book',
};

/** The page a user should land on: /login, /admin, or the student's stage page. */
export function homePathFor(me: Me | null | undefined): string {
  if (!me) return '/login';
  if (isStaffRole(me.role)) return '/admin';
  return STAGE_HOME[studentStage(me)];
}
