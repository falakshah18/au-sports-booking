import { describe, expect, it } from 'vitest';
import { rolePermissions } from '@/auth/permissions';
import { ROLE_ORDER, roleCopy, roleMatrix } from './roleCopy';

describe('roleCopy', () => {
  it('tells Super admins they can do everything, with nothing they cannot', () => {
    const copy = roleCopy('super_admin');
    expect(copy.can).toMatch(/^Everything/);
    expect(copy.can).toContain('terms');
    expect(copy.cant).toBeUndefined();
  });

  it('tells Admins they can block courts, approve IDs and add Admins, but not change the rules', () => {
    const copy = roleCopy('admin');
    expect(copy.can).toContain('block courts');
    expect(copy.can).toContain('approve IDs');
    expect(copy.can).toContain('add Admins');
    expect(copy.cant).toContain('booking rules');
    expect(copy.cant).toContain('Super admins');
    expect(copy.cant).not.toMatch(/block courts|approve IDs/i);
  });

  it('lists only the two staff roles, Super admin first', () => {
    expect(ROLE_ORDER).toEqual(['super_admin', 'admin']);
  });
});

describe('roleMatrix', () => {
  const rows = roleMatrix();

  it('has only Super admin and Admin columns, each cell "can" or "no"', () => {
    for (const row of rows) {
      expect(Object.keys(row.access).sort()).toEqual(['admin', 'super_admin']);
      for (const cell of Object.values(row.access)) expect(['can', 'no']).toContain(cell);
    }
  });

  it('gives a Super admin every row', () => {
    expect(rows.every((row) => row.access.super_admin === 'can')).toBe(true);
  });

  it('lets an Admin block courts, approve IDs and manage Admins, but not the rules or Super admins', () => {
    const access = (capability: string) => rows.find((r) => r.capability === capability)?.access;
    expect(access('Cancel bookings and block courts')).toEqual({
      super_admin: 'can',
      admin: 'can',
    });
    expect(access('Approve or reject student IDs')).toEqual({ super_admin: 'can', admin: 'can' });
    expect(access('Add or remove Admins')).toEqual({ super_admin: 'can', admin: 'can' });
    expect(access('Change booking rules and the terms students accept')).toEqual({
      super_admin: 'can',
      admin: 'no',
    });
    expect(access('Add sports and change how many courts each has')).toEqual({
      super_admin: 'can',
      admin: 'no',
    });
    expect(access('Add, change or remove Super admins')).toEqual({
      super_admin: 'can',
      admin: 'no',
    });
  });

  it('matches the permission table: the only page an Admin lacks is manage_setup', () => {
    const missing = [...rolePermissions('super_admin')].filter(
      (p) => !rolePermissions('admin').has(p),
    );
    expect(missing).toEqual(['manage_setup']);
  });
});
