import { describe, expect, it } from 'vitest';
import type { Role } from '@/lib/api/types';
import { can, normalizePermissions, Permission, PERMISSIONS, rolePermissions } from './permissions';

/** docs/03-architecture/permissions.md §4 — every role × every permission constant. */
const EXPECTED: Record<Role, Record<Permission, boolean>> = {
  super_admin: {
    [Permission.VIEW_DASHBOARD]: true,
    [Permission.VIEW_BOOKINGS]: true,
    [Permission.MANAGE_BOOKINGS]: true,
    [Permission.REVIEW_IDS]: true,
    [Permission.DELETE_ID_PHOTOS]: true,
    [Permission.BLOCK_COURTS]: true,
    [Permission.MANAGE_SETUP]: true,
    [Permission.MANAGE_STAFF]: true,
    [Permission.VIEW_HISTORY]: true,
    [Permission.VIEW_AUDIT_LOG]: true,
  },
  // Dec 14: an Admin can do everything except the Booking rules page (MANAGE_SETUP).
  admin: {
    [Permission.VIEW_DASHBOARD]: true,
    [Permission.VIEW_BOOKINGS]: true,
    [Permission.MANAGE_BOOKINGS]: true,
    [Permission.REVIEW_IDS]: true,
    [Permission.DELETE_ID_PHOTOS]: true,
    [Permission.BLOCK_COURTS]: true,
    [Permission.MANAGE_SETUP]: false,
    [Permission.MANAGE_STAFF]: true,
    [Permission.VIEW_HISTORY]: true,
    [Permission.VIEW_AUDIT_LOG]: true,
  },
  student: {
    [Permission.VIEW_DASHBOARD]: false,
    [Permission.VIEW_BOOKINGS]: false,
    [Permission.MANAGE_BOOKINGS]: false,
    [Permission.REVIEW_IDS]: false,
    [Permission.DELETE_ID_PHOTOS]: false,
    [Permission.BLOCK_COURTS]: false,
    [Permission.MANAGE_SETUP]: false,
    [Permission.MANAGE_STAFF]: false,
    [Permission.VIEW_HISTORY]: false,
    [Permission.VIEW_AUDIT_LOG]: false,
  },
};

describe('role table (fallback when GET /me has no permissions list)', () => {
  it('lists exactly the 10 documented permission constants', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(EXPECTED.super_admin).sort());
    expect(PERMISSIONS).toHaveLength(10);
  });

  const cases = (Object.keys(EXPECTED) as Role[]).flatMap((role) =>
    PERMISSIONS.map((permission) => [role, permission, EXPECTED[role][permission]] as const),
  );

  it.each(cases)('%s → %s = %s', (role, permission, expected) => {
    expect(can(role, permission)).toBe(expected);
    expect(can({ role }, permission)).toBe(expected);
  });

  it('denies everything when signed out', () => {
    for (const permission of PERMISSIONS) {
      expect(can(null, permission)).toBe(false);
      expect(can(undefined, permission)).toBe(false);
    }
  });

  it('rolePermissions: Super admin has all ten, Admin all but manage_setup, students none', () => {
    expect([...rolePermissions('super_admin')].sort()).toEqual([...PERMISSIONS].sort());
    expect([...rolePermissions('admin')].sort()).toEqual(
      PERMISSIONS.filter((p) => p !== Permission.MANAGE_SETUP).sort(),
    );
    expect(rolePermissions('student').size).toBe(0);
  });
});

describe('server permissions from GET /me win over the role table', () => {
  it('uses the list when present (either casing)', () => {
    const adminWithoutIds = {
      role: 'admin' as const,
      permissions: ['view_dashboard', 'view_bookings', 'manage_bookings', 'view_history'],
    };
    expect(can(adminWithoutIds, Permission.REVIEW_IDS)).toBe(false);
    expect(can(adminWithoutIds, Permission.MANAGE_BOOKINGS)).toBe(true);
    expect(can({ role: 'admin', permissions: ['VIEW_HISTORY'] }, Permission.VIEW_HISTORY)).toBe(
      true,
    );
    expect(can({ role: 'admin', permissions: ['VIEW_HISTORY'] }, Permission.VIEW_DASHBOARD)).toBe(
      false,
    );
  });

  it('never grants anything to students, whatever the list says', () => {
    expect(can({ role: 'student', permissions: ['block_courts'] }, Permission.BLOCK_COURTS)).toBe(
      false,
    );
  });

  it('keeps known wire values (any casing) and drops unknown ones', () => {
    expect(normalizePermissions(['block_courts', 'VIEW_HISTORY', 'make_coffee'])).toEqual([
      'block_courts',
      'view_history',
    ]);
  });

  it('uses the lowercase wire values sent by GET /me', () => {
    expect(Permission.BLOCK_COURTS).toBe('block_courts');
    expect(PERMISSIONS).toEqual([
      'view_dashboard',
      'view_bookings',
      'manage_bookings',
      'review_ids',
      'delete_id_photos',
      'block_courts',
      'manage_setup',
      'manage_staff',
      'view_history',
      'view_audit_log',
    ]);
  });
});
