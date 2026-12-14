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
