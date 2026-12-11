import { rolePermissions, type Permission } from '@/auth/permissions';
import { isStaffRole } from '@/lib/api/types';
import { db, type DbUser } from '../db';
import { apiError, requireUser } from '../utils';

/**
 * Guard for the staff-admin / history mocks, following the merged contract:
 * signed out → 401 UNAUTHENTICATED, a non-staff caller (student) → 403 FORBIDDEN,
 * a staff role without the permission → 403 FORBIDDEN_ROLE.
 */
export function requireAdmin(permission: Permission): DbUser | Response {
  const user = requireUser();
  if (user instanceof Response) return user;
  if (!isStaffRole(user.role)) {
    return apiError(403, 'FORBIDDEN', 'This page is for sports office staff only.');
  }
  if (!rolePermissions(user.role, db.settings.id_approver_roles).has(permission)) {
    return apiError(403, 'FORBIDDEN_ROLE', "You don't have permission to do this.");
  }
  return user;
}
