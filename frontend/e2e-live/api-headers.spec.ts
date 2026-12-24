import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { artefact, expect, LIVE_URL, test } from './support/live';

/**
 * Plain-HTTP checks of the deployed site (no browser): security headers, caching (which drives
 * Firebase Hosting egress cost), the manifest and its icons, public and protected API answers, and
 * three deliberately unauthenticated POSTs that must be refused. About 60 requests in total.
 */

const csp = (value: string) =>
  new Map(
    value
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((tokens) => tokens[0])
      .map((tokens) => [tokens[0].toLowerCase(), tokens.slice(1)] as const),
  );

/** `camera=(self), microphone=()` as feature -> its allowlist, e.g. `self` or `` (none). */
const permissions = (value: string) =>
  new Map(
    value
      .split(',')
      .map((part) => /^\s*([\w-]+)\s*=\s*\(([^)]*)\)\s*$/.exec(part))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => [match[1].toLowerCase(), match[2].trim().replace(/\s+/g, ' ')] as const),
  );

/** The hashed files index.html loads (script, CSS, fonts, icons). */
async function shellAssets(request: APIRequestContext): Promise<string[]> {
  const html = await (await request.get('/')).text();
  return [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
}

test.describe('security headers on HTML', () => {
  for (const path of ['/', '/login', '/privacy', '/book', '/admin/staff']) {
    test(`${path}`, async ({ request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(200);
      const h = response.headers();
      expect(h['content-type']).toMatch(/text\/html/);
      // HSTS: at least a year (Firebase adds includeSubDomains; preload on web.app).
      const maxAge = Number(/max-age=(\d+)/.exec(h['strict-transport-security'] ?? '')?.[1] ?? 0);
      expect(maxAge).toBeGreaterThanOrEqual(31_536_000);
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['referrer-policy']).toMatch(
        /strict-origin-when-cross-origin|no-referrer|same-origin/,
      );
      // The campus geofence (#350, src/lib/location.ts) asks this page for the location, so
      // geolocation is allowed for the site itself and for nothing it embeds; `geolocation=()`
      // would block it and stop every booking. No microphone, payments or USB for anyone.
      const allowed = permissions(h['permissions-policy'] ?? '');
      expect(allowed.get('geolocation'), 'geolocation: this site only').toBe('self');
      expect(allowed.get('microphone'), 'microphone: nobody').toBe('');
      expect(allowed.get('payment'), 'payment: nobody').toBe('');
      expect(allowed.get('usb'), 'usb: nobody').toBe('');
      expect(h['x-frame-options']).toBe('DENY');
      expect(h['cross-origin-opener-policy']).toBeTruthy();
      const policy = csp(h['content-security-policy'] ?? '');
      expect(policy.get('default-src')).toEqual(["'self'"]);
      expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
      expect(policy.get('script-src')).not.toContain("'unsafe-eval'");
      expect(policy.get('object-src')).toEqual(["'none'"]);
      expect(policy.get('frame-ancestors')).toEqual(["'none'"]);
      expect(policy.get('base-uri')).toBeTruthy();
      expect(policy.get('form-action')).toBeTruthy();
      expect(h['server'] ?? '').not.toMatch(/\d/); // no version banner
      expect(h['x-powered-by']).toBeUndefined();
    });
  }
});

test.describe('caching (drives Hosting egress)', () => {
  test('index.html, sw.js and the manifest revalidate; hashed assets are immutable for a year', async ({
    request,
  }, testInfo) => {
    for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest']) {
      const r = await request.get(path);
      expect(r.status(), path).toBe(200);
      expect(r.headers()['cache-control'], path).toMatch(/no-cache|max-age=0/);
      expect(r.headers()['etag'], `${path} has an ETag for 304s`).toBeTruthy();
    }
    const assets = await shellAssets(request);
    expect(assets.length).toBeGreaterThan(3);
    const sizes: Record<string, { encoding: string; bytes: number; cacheControl: string }> = {};
    for (const path of assets) {
      const r = await request.get(path, { headers: { 'accept-encoding': 'br, gzip' } });
      expect(r.status(), path).toBe(200);
      expect(r.headers()['cache-control'], path).toBe('public, max-age=31536000, immutable');
      sizes[path] = {
        encoding: r.headers()['content-encoding'] ?? 'identity',
        bytes: Number(r.headers()['content-length'] ?? (await r.body()).length),
        cacheControl: r.headers()['cache-control'],
      };
      if (/\.(js|css|svg)$/.test(path)) {
        expect(r.headers()['content-encoding'], `${path} is compressed`).toMatch(/br|gzip/);
      }
    }
    artefact(testInfo, 'shell-assets.json', JSON.stringify(sizes, null, 2));
  });

  test('conditional requests: hashed assets answer 304 (HTML behaviour recorded)', async ({
    request,
  }, testInfo) => {
    const conditional = async (path: string) => {
      const first = await request.get(path, { headers: { 'accept-encoding': 'br' } });
      const etag = first.headers()['etag'];
      const again = await request.get(path, {
        headers: { 'accept-encoding': 'br', 'if-none-match': etag },
      });
      return again.status();
    };
    const asset = (await shellAssets(request)).find((p) => p.endsWith('.js'))!;
    expect(await conditional(asset), asset).toBe(304);
    // Firebase Hosting answers no-cache documents with a full 200 even when the ETag matches
    // (observed 22 Dec 2026): index.html, sw.js and the manifest are re-sent on every visit.
    const html = { '/': await conditional('/'), '/sw.js': await conditional('/sw.js') };
    testInfo.annotations.push({
      type: 'If-None-Match on no-cache documents',
      description: JSON.stringify(html),
    });
  });

  test('missing files: robots.txt, favicon.ico and 404s are small (bots hit them)', async ({
    request,
  }, testInfo) => {
    const out: Record<string, { status: number; bytes: number; type: string }> = {};
    for (const path of [
      '/robots.txt',
      '/favicon.ico',
      '/apple-touch-icon.png',
      '/sitemap.xml',
      '/.well-known/security.txt',
    ]) {
      const r = await request.get(path);
      out[path] = {
        status: r.status(),
        bytes: (await r.body()).length,
        type: r.headers()['content-type'] ?? '',
      };
    }
    artefact(testInfo, 'missing-files.json', JSON.stringify(out, null, 2));
    testInfo.annotations.push({ type: 'missing files', description: JSON.stringify(out) });
    // Firebase's default 404 page is ~21 KB of HTML plus a Google Fonts request; a robots.txt or a
    // tiny 404.html keeps crawler traffic near zero bytes.
    expect.soft(out['/robots.txt'].status, 'robots.txt exists').toBe(200);
    expect.soft(out['/favicon.ico'].bytes, 'favicon.ico 404 body').toBeLessThan(5_000);
  });

  test('no source maps are published', async ({ request }) => {
    for (const path of (await shellAssets(request)).filter((p) => p.endsWith('.js'))) {
      const body = await (await request.get(path)).text();
      expect(body, path).not.toMatch(/\/\/# sourceMappingURL=/);
      expect((await request.get(`${path}.map`)).status(), `${path}.map`).toBe(404);
    }
  });
});

test.describe('transport', () => {
  test('http:// redirects to https:// in one hop', async () => {
    const plain = await playwrightRequest.newContext({
      baseURL: LIVE_URL.replace(/^https:/, 'http:'),
    });
    const r = await plain.get('/login', { maxRedirects: 0 });
    expect([301, 308]).toContain(r.status());
    expect(r.headers()['location']).toMatch(/^https:\/\//);
    await plain.dispose();
  });
});

test.describe('manifest', () => {
  test('is complete and every icon is the size it claims', async ({ request }, testInfo) => {
    const r = await request.get('/manifest.webmanifest');
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toMatch(/application\/manifest\+json/);
    const m = (await r.json()) as Record<string, unknown> & {
      icons: { src: string; sizes: string; type: string; purpose?: string }[];
    };
    const html = await (await request.get('/')).text();
    const theme = /<meta name="theme-color" content="([^"]+)"/.exec(html)?.[1];
    expect(m.name).toBe('Ahmedabad University Sports Booking');
    expect(m.short_name).toBeTruthy();
    expect(m.start_url).toBe('/');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe(theme);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.lang).toBe('en-IN');
    const any = m.icons.filter((i) => (i.purpose ?? 'any').split(' ').includes('any'));
    const maskable = m.icons.filter((i) => (i.purpose ?? '').split(' ').includes('maskable'));
    expect(any.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(maskable.map((i) => i.sizes)).toContain('512x512');
    for (const icon of m.icons) {
      const res = await request.get(icon.src);
      expect(res.status(), icon.src).toBe(200);
      expect(res.headers()['content-type'], icon.src).toMatch(/image\/png/);
      const png = await res.body();
      const [w, h] = icon.sizes.split('x').map(Number);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], `${icon.src} real size`).toEqual([w, h]);
    }
    // Recommended (not required) members: reported, not failed.
    const missing = ['id', 'screenshots', 'shortcuts', 'categories', 'orientation'].filter(
      (k) => !(k in m),
    );
    const advisories = [
      ...missing.map((k) => `missing "${k}"`),
      ...(String(m.short_name).length > 12
        ? [
            `short_name "${String(m.short_name)}" is ${String(m.short_name).length} chars (>12 may be truncated on Android launchers)`,
          ]
        : []),
    ];
    testInfo.annotations.push({
      type: 'manifest advisories',
      description: advisories.join('; ') || 'none',
    });
    artefact(testInfo, 'manifest.json', JSON.stringify({ manifest: m, advisories }, null, 2));
  });
});

test.describe('API, signed out', () => {
  test('health answers JSON and is never cached', async ({ request }) => {
    for (const path of ['/api/v1/health', '/api/v1/health/live']) {
      const r = await request.get(path);
      expect(r.status(), path).toBe(200);
      expect(r.headers()['content-type']).toMatch(/application\/json/);
      expect(r.headers()['cache-control']).toMatch(/no-store/);
    }
    expect((await (await request.get('/api/v1/health')).json()) as unknown).toMatchObject({
      status: 'ok',
    });
  });

  test('the privacy notice is public; everything personal answers 401 JSON', async ({
    request,
  }) => {
    const privacy = await request.get('/api/v1/privacy');
    expect(privacy.status()).toBe(200);
    expect(((await privacy.json()) as { body?: string }).body).toBeTruthy();
    for (const path of [
      '/api/v1/me',
      '/api/v1/terms',
      '/api/v1/me/bookings',
      '/api/v1/me/quota/today',
      '/api/v1/sports',
      '/api/v1/slots',
      '/api/v1/admin/home',
      '/api/v1/admin/users',
      '/api/v1/admin/audit-logs',
    ]) {
      const r = await request.get(path);
      expect([401, 403, 404], path).toContain(r.status());
      expect(r.headers()['content-type'], path).toMatch(/application\/json/);
      expect(r.headers()['cache-control'], path).toMatch(/no-store/);
      const body = (await r.json()) as { error_code?: string; detail?: unknown };
      expect(body.error_code, path).toBeTruthy();
      expect(JSON.stringify(body), `${path} leaks no stack trace`).not.toMatch(
        /Traceback|File "|sqlalchemy/i,
      );
    }
  });

  test('unknown API paths are JSON 404s (never the app page), docs are off in production', async ({
    request,
  }) => {
    for (const path of [
      '/api/v1/no-such-endpoint',
      '/api/v1/docs',
      '/api/v1/openapi.json',
      '/api/v1/redoc',
    ]) {
      const r = await request.get(path);
      expect(r.status(), path).toBe(404);
      expect(r.headers()['content-type'], path).toMatch(/application\/json/);
    }
  });

  test('CORS: a foreign Origin is not echoed back', async ({ request }, testInfo) => {
    const r = await request.get('/api/v1/health', { headers: { origin: 'https://evil.example' } });
    expect(r.headers()['access-control-allow-origin'] ?? '').not.toMatch(/evil\.example|\*/);
    // Starlette's CORSMiddleware adds Allow-Credentials on every answer; without a matching
    // Allow-Origin a browser still refuses to share the response, so it is recorded, not failed.
    testInfo.annotations.push({
      type: 'CORS on foreign origin',
      description: `ACAO=${r.headers()['access-control-allow-origin'] ?? '(none)'} ACAC=${r.headers()['access-control-allow-credentials'] ?? '(none)'}`,
    });
    const preflight = await request.fetch('/api/v1/auth/logout', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(preflight.headers()['access-control-allow-origin'] ?? '').not.toMatch(
      /evil\.example|\*/,
    );
    expect(preflight.status()).toBeGreaterThanOrEqual(400);
  });

  test('three unauthenticated POSTs are refused without a 5xx (CSRF/auth)', async ({
    request,
  }, testInfo) => {
    const out: Record<string, number> = {};
    const logout = await request.post('/api/v1/auth/logout', {
      headers: { origin: 'https://evil.example' },
    });
    out['POST /auth/logout (foreign origin, no cookies)'] = logout.status();
    const booking = await request.post('/api/v1/bookings', {
      headers: { origin: LIVE_URL, 'content-type': 'application/json' },
      data: {},
    });
    out['POST /bookings (no session, no CSRF)'] = booking.status();
    const google = await request.post('/api/v1/auth/google', {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      data: { credential: 'not-a-real-token' },
    });
    out['POST /auth/google (bogus token, foreign origin)'] = google.status();
    testInfo.annotations.push({ type: 'POST results', description: JSON.stringify(out) });
    for (const [name, status] of Object.entries(out)) {
      expect(status, name).toBeGreaterThanOrEqual(400);
      expect(status, name).toBeLessThan(500);
    }
    // Logout without a session is harmless either way, but a booking must never be accepted.
    expect([401, 403]).toContain(booking.status());
  });

  test('dot-files and repo paths never leak (SPA shell or 404 only)', async ({ request }) => {
    for (const path of [
      '/.env',
      '/.git/config',
      '/.git/HEAD',
      '/firebase.json',
      '/package.json',
      '/mockServiceWorker.js',
    ]) {
      const r = await request.get(path);
      const body = await r.text();
      expect(body, path).not.toMatch(
        /\[core\]|ref: refs\/|"hosting"\s*:|"dependencies"\s*:|Mock Service Worker/,
      );
    }
  });
});

test.describe('hosts', () => {
  // Playwright needs the fixtures argument destructured even when no fixture is used.
  // eslint-disable-next-line no-empty-pattern
  test('the firebaseapp.com twin host (duplicate origin) is noted', async ({}, testInfo) => {
    const twin = LIVE_URL.replace('.web.app', '.firebaseapp.com');
    test.skip(twin === LIVE_URL, 'not a web.app host');
    const ctx = await playwrightRequest.newContext();
    const r = await ctx.get(`${twin}/login`, { maxRedirects: 0 });
    testInfo.annotations.push({
      type: 'firebaseapp.com',
      description: `${r.status()} ${r.headers()['location'] ?? ''}`,
    });
    await ctx.dispose();
  });
});
