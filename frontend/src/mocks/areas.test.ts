import type { RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';
import { MOCK_AREAS, parseMockAreas } from '@/lib/env';
import { areaForPath, filterHandlersByAreas } from './areas';
import { handlers, handlersForAreas } from './handlers';

describe('areaForPath', () => {
  it.each([
    ['/auth/google', 'auth'],
    ['/auth/logout', 'auth'],
    ['/me', 'auth'],
    ['/programs', 'onboarding'],
    ['/me/onboarding', 'onboarding'],
    ['/sports', 'booking'],
    ['/slots', 'booking'],
    ['/bookings', 'booking'],
    ['/bookings/:id/cancel', 'myBookings'],
    ['/me/bookings', 'myBookings'],
    ['/me/quota/today', 'myBookings'],
    ['/admin/home', 'staffToday'],
    ['/admin/bookings/today', 'staffToday'],
    ['/admin/bookings/roster', 'staffToday'],
    ['/admin/bookings/:id/override', 'staffToday'],
    ['/admin/users', 'idChecks'],
    ['/admin/users/bulk-approve', 'idChecks'],
    ['/admin/users/:id/id-card/:side', 'idChecks'],
    ['/admin/blocks/preview', 'staffSetup'],
    ['/admin/sports/:id', 'staffSetup'],
    ['/admin/venues', 'staffSetup'],
    ['/admin/programs/:id', 'staffSetup'],
    ['/admin/staff', 'staffSetup'],
    ['/admin/settings', 'staffSetup'],
    ['/admin/bookings/history', 'staffReports'],
    ['/admin/analytics', 'staffReports'],
    ['/admin/audit-logs', 'staffReports'],
    ['/admin/email-outbox/:id', 'staffReports'],
  ])('%s belongs to %s', (path, area) => {
    expect(areaForPath(path)).toBe(area);
  });

  it('returns null for unknown paths', () => {
    expect(areaForPath('/nope')).toBeNull();
  });
});

describe('parseMockAreas', () => {
  it('treats unset as all areas, empty as none, and ignores unknown names', () => {
    expect(parseMockAreas(undefined)).toEqual(MOCK_AREAS);
    expect(parseMockAreas('')).toEqual([]);
    expect(parseMockAreas(' staffSetup , bogus ')).toEqual(['staffSetup']);
  });
});

describe('filterHandlersByAreas', () => {
  const paths = (list: readonly RequestHandler[]) =>
    list.map(
      (h) =>
        `${(h.info as unknown as { method: string }).method} ${(h.info as unknown as { path: string }).path}`,
    );

  it('keeps only the handlers of the listed areas and drops the 501 catch-all', () => {
    const kept = paths(filterHandlersByAreas(handlers, ['staffSetup']));
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.every((p) => p.includes('/admin/'))).toBe(true);
    expect(kept.some((p) => p.endsWith('/admin/blocks'))).toBe(true);
    expect(kept.some((p) => p.endsWith('/slots'))).toBe(false);
    expect(kept.some((p) => p.endsWith('/*'))).toBe(false);
  });

  it('serves every area handler when all areas are listed, and nothing for an empty list', () => {
    expect(filterHandlersByAreas(handlers, MOCK_AREAS).length).toBeGreaterThan(30);
    expect(filterHandlersByAreas(handlers, [])).toEqual([]);
    expect(handlersForAreas([]).length).toBe(1); // just the latency pass-through
  });
});
