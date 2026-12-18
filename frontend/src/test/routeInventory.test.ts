import { describe, expect, it } from 'vitest';
import { routes } from '@/router';
import { makeMe } from './utils';
import { guardOutcome, routeInventory } from './routeInventory';

describe('routeInventory (read from src/router.tsx)', () => {
  const { pages, redirects } = routeInventory(routes);
  const paths = pages.map((p) => p.path);

  it('finds every page once, with absolute paths', () => {
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) expect(path === '*' || path.startsWith('/')).toBe(true);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/login',
        '/onboarding/photos',
        '/terms',
        '/pending',
        '/rejected',
        '/reverify',
        '/book',
        '/my-bookings',
        '/profile',
        '/admin',
        '/admin/today',
        '/admin/verifications',
        '/admin/audit',
        '*',
      ]),
    );
  });

  it('reads the guards from the elements, root first', () => {
    const today = pages.find((p) => p.path === '/admin/today')!;
    expect(today.guards).toEqual([
      { kind: 'staff', permission: undefined },
      { kind: 'staff', permission: 'view_bookings' },
    ]);
    const myBookings = pages.find((p) => p.path === '/my-bookings')!;
    expect(myBookings.guards).toEqual([
      { kind: 'student', allow: ['approved'], sendsPhotos: false, termsGate: false },
    ]);
    expect(pages.find((p) => p.path === '/login')!.guards).toEqual([{ kind: 'signed_out' }]);
  });

  it('sends every redirect to a page that exists', () => {
    expect(redirects.length).toBeGreaterThan(0);
    for (const { to } of redirects) {
      expect(to === 'home' || paths.includes(to)).toBe(true);
    }
  });
});

describe('guardOutcome', () => {
  const student = makeMe();
  const admin = makeMe({ role: 'admin' });

  it('lets an approved student into student pages and sends staff away', () => {
    const guards = [
      { kind: 'student', allow: ['approved'], sendsPhotos: false, termsGate: false },
    ] as const;
    expect(guardOutcome(student, guards)).toBe('page');
    expect(guardOutcome(admin, guards)).toBe('redirect');
    expect(guardOutcome(null, guards)).toBe('redirect');
  });

  it('shows "no access" to staff without the permission, and redirects students', () => {
    // Booking rules are the one thing only a Super admin has (an Admin gets "no access").
    const guards = [{ kind: 'staff' }, { kind: 'staff', permission: 'manage_setup' }] as const;
    expect(guardOutcome(admin, guards)).toBe('no_access');
    expect(guardOutcome(student, guards)).toBe('redirect');
    expect(guardOutcome(makeMe({ role: 'super_admin' }), guards)).toBe('page');
  });

  it('keeps signed-in users off the sign-in page', () => {
    expect(guardOutcome(student, [{ kind: 'signed_out' }])).toBe('redirect');
    expect(guardOutcome(null, [{ kind: 'signed_out' }])).toBe('page');
  });
});
