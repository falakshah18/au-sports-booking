import { describe, expect, it } from 'vitest';
import { makeMe } from '@/test/utils';
import {
  BOOKING_NAV,
  MOBILE_TABS,
  MORE_NAV,
  PRIMARY_NAV,
  STAFF_NAV,
  visibleNavItems,
} from './staffNav';

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('staffNav', () => {
  it('the Privacy notice page is in the Manage group, for Super admins only', () => {
    expect(STAFF_NAV.privacy).toMatchObject({
      label: 'Privacy notice',
      to: '/admin/privacy',
      permission: 'manage_setup',
    });
    expect(ids(visibleNavItems('super_admin', MORE_NAV))).toContain('privacy');
    expect(ids(visibleNavItems('admin', MORE_NAV))).not.toContain('privacy');
    expect(ids(visibleNavItems(makeMe({ role: 'admin' }), MORE_NAV))).not.toContain('privacy');
  });

  it('a server list that leaves out manage_setup hides it even from a Super admin', () => {
    const me = makeMe({ role: 'super_admin', permissions: ['view_dashboard'] });
    expect(ids(visibleNavItems(me, MORE_NAV))).toEqual([]);
  });

  it('students and signed-out visitors see no staff item at all', () => {
    for (const subject of ['student', null, undefined] as const) {
      expect(visibleNavItems(subject, [...PRIMARY_NAV, ...MORE_NAV])).toEqual([]);
    }
  });

  it('booking items need can_book from GET /me (a bare role never books)', () => {
    expect(visibleNavItems('admin', BOOKING_NAV)).toEqual([]);
    expect(ids(visibleNavItems(makeMe({ role: 'admin', can_book: true }), BOOKING_NAV))).toEqual([
      'book',
      'mybookings',
    ]);
    expect(visibleNavItems(makeMe({ role: 'admin', can_book: false }), BOOKING_NAV)).toEqual([]);
  });

  it('keeps the five phone tabs for both roles, More last', () => {
    expect(MOBILE_TABS.super_admin).toEqual(['home', 'today', 'ids', 'blocks', 'more']);
    expect(MOBILE_TABS.admin).toEqual(MOBILE_TABS.super_admin);
  });

  it('every item has a label, a short tab label and an /admin or booking path', () => {
    for (const item of Object.values(STAFF_NAV)) {
      expect(item.label.trim()).not.toBe('');
      expect(item.tabLabel.trim()).not.toBe('');
      expect(item.to).toMatch(/^\/(admin|book$|my-bookings$)/);
      expect(item.label).not.toMatch(/\bAU\b/);
    }
  });
});
