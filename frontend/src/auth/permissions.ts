import type { Me, Role } from '@/lib/api/types';

/**
 * Staff permission constants — docs/03-architecture/permissions.md §4, exactly. Uppercase names in
 * code (`Permission.BLOCK_COURTS`), lowercase wire values (`'block_courts'`) as sent by `GET /me`.
 *
 * Two staff roles. An Admin can do everything a Super admin can except the setup pages
 * (MANAGE_SETUP: Sports & courts, Booking rules, and Rules & regulations, i.e. publishing the terms).
 *
 * | Permission        | Roles                |
 * |-------------------|----------------------|
 * | VIEW_DASHBOARD    | super_admin, admin   |
 * | VIEW_BOOKINGS     | super_admin, admin   |
 * | MANAGE_BOOKINGS   | super_admin, admin   |
 * | REVIEW_IDS        | super_admin, admin   |
 * | DELETE_ID_PHOTOS  | super_admin, admin   |
 * | BLOCK_COURTS      | super_admin, admin   |
 * | MANAGE_SETUP      | super_admin (Sports & courts, Booking rules, Rules & regulations) |
 * | MANAGE_STAFF      | super_admin, admin (an Admin manages Admins only; the API enforces it) |
 * | VIEW_HISTORY      | super_admin, admin   |
 * | VIEW_AUDIT_LOG    | super_admin, admin   |
 *
 * Students have none. UI rule: hide (don't disable) what a role can't use — the API enforces.
 */
export const Permission = {
  VIEW_DASHBOARD: 'view_dashboard',
  VIEW_BOOKINGS: 'view_bookings',
  MANAGE_BOOKINGS: 'manage_bookings',
  REVIEW_IDS: 'review_ids',
  DELETE_ID_PHOTOS: 'delete_id_photos',
  BLOCK_COURTS: 'block_courts',
  MANAGE_SETUP: 'manage_setup',
  MANAGE_STAFF: 'manage_staff',
  VIEW_HISTORY: 'view_history',
  VIEW_AUDIT_LOG: 'view_audit_log',
} as const;

/** A permission's wire value, exactly as `GET /me` sends it in `permissions` ("block_courts"). */
export type Permission = (typeof Permission)[keyof typeof Permission];

export const PERMISSIONS: readonly Permission[] = Object.values(Permission);

const ADMIN: readonly Permission[] = [
  Permission.VIEW_DASHBOARD,
  Permission.VIEW_BOOKINGS,
  Permission.MANAGE_BOOKINGS,
  Permission.REVIEW_IDS,
  Permission.DELETE_ID_PHOTOS,
  Permission.BLOCK_COURTS,
  Permission.MANAGE_STAFF,
  Permission.VIEW_HISTORY,
  Permission.VIEW_AUDIT_LOG,
];

/** Role table, fixed per role — mirrors the backend's `permissions_for()`. */
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  student: [],
  admin: ADMIN,
  super_admin: [...ADMIN, Permission.MANAGE_SETUP],
};

/** Effective permissions for a role. */
export function rolePermissions(role: Role): ReadonlySet<Permission> {
  return new Set<Permission>(ROLE_PERMISSIONS[role]);
}

/** Keeps the known values of the server's `permissions` list (tolerates uppercase too). */
export function normalizePermissions(raw: readonly string[]): Permission[] {
  const known = new Set<string>(PERMISSIONS);
  return raw.map((p) => p.toLowerCase()).filter((p): p is Permission => known.has(p));
}

/** Who is being checked: a bare role, or a user (e.g. `Me`) that may carry server permissions. */
export type PermissionSubject =
  Role | (Pick<Me, 'role'> & { permissions?: readonly string[] | null }) | null | undefined;

/**
 * Can this user/role use `permission`?
 * 1. If the subject carries `permissions` from `GET /me`, that list wins (server-computed).
 * 2. Otherwise fall back to the role table.
 * So the mock backend and the real API behave the same.
 */
export function can(subject: PermissionSubject, permission: Permission): boolean {
  if (!subject) return false;
  if (typeof subject === 'string') {
    return rolePermissions(subject).has(permission);
  }
  if (subject.role === 'student') return false;
  if (subject.permissions) return normalizePermissions(subject.permissions).includes(permission);
  return rolePermissions(subject.role).has(permission);
}
