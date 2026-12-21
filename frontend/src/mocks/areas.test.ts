import type { RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';
import { MOCK_AREAS, parseMockAreas } from '@/lib/env';
import { areaForPath, filterHandlersByAreas, relativeApiPath } from './areas';
import { handlers, handlersForAreas } from './handlers';

describe('areaForPath', () => {
  it.each([
    ['/auth/google', 'auth'],
    ['/auth/logout', 'auth'],
    ['/me', 'auth'],
    ['/me/onboarding', 'onboarding'],
    // The rules and the privacy notice (21 Dec 2026): students read them before the ID upload.
    ['/terms', 'onboarding'],
    ['/me/terms', 'onboarding'],
    ['/privacy', 'onboarding'],
    ['/sports', 'booking'],
    ['/slots', 'booking'],
    ['/slots/summary', 'booking'],
    ['/bookings', 'booking'],
    ['/bookings/:id/cancel', 'myBookings'],
    ['/me/bookings', 'myBookings'],
    ['/me/quota/today', 'myBookings'],
    ['/admin/home', 'staffToday'],
    ['/admin/bookings/today', 'staffToday'],
    ['/admin/bookings/roster', 'staffToday'],
    ['/admin/bookings/:id/override', 'staffToday'],
    ['/admin/users', 'idChecks'],
    ['/admin/users/:id', 'idChecks'],
    ['/admin/users/:id/status', 'idChecks'],
    ['/admin/users/:id/id-card/:side', 'idChecks'],
    // Built (#41): goes to the real API together with the list it approves from.
    ['/admin/users/bulk-approve', 'idChecks'],
    // Not built yet (#42, #44): their own area, so idChecks can use the real API.
    ['/admin/users/:id/verification', 'idCheckTools'],
    ['/admin/users/:id/id-card', 'idCheckTools'],
    ['/admin/blocks/preview', 'staffSetup'],
    ['/admin/staff', 'staffSetup'],
    ['/admin/settings', 'staffSetup'],
    ['/admin/sports', 'staffSetup'],
    ['/admin/sports/:id', 'staffSetup'],
    ['/admin/terms', 'staffSetup'],
    ['/admin/privacy', 'staffSetup'],
    ['/admin/bookings/history', 'staffReports'],
    ['/admin/analytics', 'staffAnalytics'],
    ['/admin/audit-logs', 'staffReports'],
    ['/admin/email-outbox/:id', 'staffReports'],
  ])('%s belongs to %s', (path, area) => {
    expect(areaForPath(path)).toBe(area);
  });

  it('returns null for unknown paths', () => {
    expect(areaForPath('/nope')).toBeNull();
  });

  it.each(['/programs', '/admin/programs/:id', '/admin/venues', '/admin/venues/:id'])(
    'the retired %s path is no longer mocked',
    (path) => {
      expect(areaForPath(path)).toBeNull();
    },
  );
});

describe('parseMockAreas', () => {
  it('treats unset as all areas, empty as none, and ignores unknown names', () => {
    expect(parseMockAreas(undefined)).toEqual(MOCK_AREAS);
    expect(parseMockAreas('')).toEqual([]);
    expect(parseMockAreas(' staffSetup , bogus ')).toEqual(['staffSetup']);
  });

  it.each([
    ['whitespace only', '   ', []],
    ['commas only', ',,, ,', []],
    ['duplicates collapse', 'auth,auth, auth', ['auth']],
    ['order follows MOCK_AREAS', 'staffReports,auth', ['auth', 'staffReports']],
    ['names are case-sensitive', 'Auth,BOOKING,staffsetup', []],
    ['other separators are not split', 'auth;booking auth|booking', []],
    ['newlines and tabs inside a name', 'auth\nbooking,\tbooking\t', ['booking']],
    ['wildcards are not areas', '*,all,true', []],
    ['prototype keys', '__proto__,constructor,toString,hasOwnProperty', []],
    ['quotes are not stripped here', '"auth",\'booking\'', []],
    ['unicode look-alikes', 'аuth,bookіng', []], // Cyrillic а and і
    ['a very long junk value', 'x'.repeat(100_000) + ',auth', ['auth']],
  ])('%s', (_name, raw, expected) => {
    expect(parseMockAreas(raw)).toEqual(expected);
  });
});

describe('areaForPath with near-miss paths', () => {
  it.each([
    '/me/',
    '/meeting',
    '/sportsX',
    '/slots/../admin/settings',
    '/admin/users-export',
    '/admin/settings/extra',
    '/terms/extra',
    '/privacy/',
    '/me/terms/x',
    '/admin/privacyx',
    '/admin/bookings/history/extra',
    '/admin',
    '',
    '/',
    '/AUTH/google',
  ])('%j belongs to no area', (path) => {
    expect(areaForPath(path)).toBeNull();
  });

  it('a query string is not part of the path the handlers are matched on', () => {
    expect(areaForPath('/slots?sport_id=1')).toBeNull();
    expect(areaForPath('/slots')).toBe('booking');
  });
});

describe('relativeApiPath', () => {
  it.each([
    ['*/api/v1/slots', '/slots'],
    ['/api/v1/admin/users/:id', '/admin/users/:id'],
    ['/api/v1', '/'],
    ['/assets/app.js', null],
    ['/api/v10/slots', '0/slots'],
  ])('%s → %s', (full, relative) => {
    expect(relativeApiPath(full)).toBe(relative);
  });
});

/** `METHOD path` of each area handler (the latency pass-through and the 501 catch-all are `/*`). */
function handlerPaths(list: readonly RequestHandler[]): { method: string; path: string }[] {
  return list
    .map((h) => h.info as unknown as { method: unknown; path: unknown })
    .filter((info) => typeof info.path === 'string' && !info.path.endsWith('/*'))
    .map((info) => ({ method: String(info.method), path: info.path as string }));
}

describe('every mock handler belongs to an area', () => {
  // 21 Dec 2026: /terms had no area, so with VITE_MOCK_AREAS set the terms page went to the real
  // API and "didn't load". A handler without an area is silently dropped by the area switch.
  it.each(handlerPaths(handlers).map(({ method, path }) => [`${method} ${path}`, path] as const))(
    '%s has an area',
    (_name, path) => {
      const relative = relativeApiPath(path);
      expect(relative).not.toBeNull();
      expect(areaForPath(relative!)).not.toBeNull();
    },
  );

  it('so switching every area on keeps every handler', () => {
    const all = handlerPaths(handlers);
    expect(all.length).toBeGreaterThan(30);
    expect(handlerPaths(filterHandlersByAreas(handlers, MOCK_AREAS))).toEqual(all);
  });

  it('serves the rules and the privacy notice with onboarding, and their editors with staff setup', () => {
    const onboarding = handlerPaths(filterHandlersByAreas(handlers, ['onboarding'])).map(
      ({ method, path }) => `${method} ${path.replace(/^.*\/api\/v1/, '')}`,
    );
    expect(onboarding).toEqual(
      expect.arrayContaining(['GET /terms', 'POST /me/terms', 'GET /privacy']),
    );
    const setup = handlerPaths(filterHandlersByAreas(handlers, ['staffSetup'])).map(
      ({ method, path }) => `${method} ${path.replace(/^.*\/api\/v1/, '')}`,
    );
    expect(setup).toEqual(
      expect.arrayContaining([
        'GET /admin/terms',
        'POST /admin/terms',
        'GET /admin/privacy',
        'POST /admin/privacy',
      ]),
    );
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

  it('idChecks keeps the built ID-check handlers; the unbuilt ones are only in idCheckTools', () => {
    const checks = paths(filterHandlersByAreas(handlers, ['idChecks']));
    const tools = paths(filterHandlersByAreas(handlers, ['idCheckTools']));
    expect(checks.some((p) => p.startsWith('GET ') && p.endsWith('/admin/users'))).toBe(true);
    expect(checks.some((p) => p.endsWith('/admin/users/:id/status'))).toBe(true);
    // Bulk approve (#41) is built: with idChecks off it reaches the real API, never the mock.
    expect(
      checks.some((p) => p.startsWith('POST ') && p.endsWith('/admin/users/bulk-approve')),
    ).toBe(true);
    expect(checks.some((p) => /verification|DELETE/.test(p))).toBe(false);
    expect(tools.map((p) => p.replace(/^.*\/api\/v1/, '')).sort()).toEqual([
      '/admin/users/:id/id-card',
      '/admin/users/:id/verification',
    ]);
  });

  it('serves every area handler when all areas are listed, and nothing for an empty list', () => {
    expect(filterHandlersByAreas(handlers, MOCK_AREAS).length).toBeGreaterThan(30);
    expect(filterHandlersByAreas(handlers, [])).toEqual([]);
    expect(handlersForAreas([]).length).toBe(1); // just the latency pass-through
  });
});
