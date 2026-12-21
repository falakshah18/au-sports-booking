import { expect, test as base } from '@playwright/test';
import { GOOGLE } from './helpers/test';

// Every other spec runs with service workers blocked (playwright.config.ts), so a worker never
// hides a request from `page.route` or serves a kept file. This one runs with them on.
//
// It uses Playwright's own `test`, not helpers/test.ts: that one installs Playwright's fake clock,
// which also replaces `performance`, so the page could not name the files it loaded (KEEP,
// ADR-016) and a real first visit would not be what is tested. Nothing here depends on the time.
const test = base.extend({
  // `provide` is Playwright's fixture callback (not named `use`, which the React hooks lint reads).
  context: async ({ context }, provide) => {
    await context.route(GOOGLE, (route) => route.abort('blockedbyclient'));
    await provide(context);
  },
});
test.use({ serviceWorkers: 'allow' });

/** ADR-015: the installed app opens offline, never keeps anything from the API, and is a PWA. */
test.describe('service worker', () => {
  test('registers, keeps the app shell and no API answer, and opens offline', async ({
    page,
    context,
  }) => {
    await page.goto('/login');
    await expect(page).toHaveTitle(/sign in/i);

    // Registered, active and in control of this page (the worker claims its first page). The
    // scripts run in the page as text: the e2e project has no browser types.
    await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
    await expect
      .poll(() => page.evaluate('navigator.serviceWorker.controller !== null'))
      .toBe(true);

    // On a first visit the page loaded its files before the worker existed; the page names them
    // and the worker copies them in the background (KEEP, ADR-016). Wait until every built file
    // this page loaded is kept, as it is a moment after any real first visit.
    await expect
      .poll(
        () =>
          page.evaluate<number>(`(async () => {
            const loaded = performance.getEntriesByType('resource').map((e) => e.name)
              .filter((u) => u.startsWith(location.origin + '/assets/'));
            const names = (await caches.keys()).filter((n) => n.startsWith('au-sports-'));
            if (names.length !== 1) return -1;
            const cache = await caches.open(names[0]);
            let missing = 0;
            for (const url of loaded) if (!(await cache.match(url, { ignoreVary: true }))) missing++;
            return missing;
          })()`),
        { timeout: 15_000 },
      )
      .toBe(0);

    // What it keeps: the shell and built files; never a single /api/ answer.
    const kept = await page.evaluate<{ names: number; urls: string[] }>(`(async () => {
      const names = (await caches.keys()).filter((name) => name.startsWith('au-sports-'));
      const urls = [];
      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) urls.push(new URL(request.url).pathname);
      }
      return { names: names.length, urls };
    })()`);
    expect(kept.names).toBe(1);
    expect(kept.urls).toContain('/index.html');
    expect(kept.urls).toContain('/manifest.webmanifest');
    expect(kept.urls.some((url) => url.startsWith('/assets/'))).toBe(true);
    expect(kept.urls.filter((url) => url.startsWith('/api'))).toEqual([]);

    // The worker script is fetched fresh every time.
    const worker = await page.request.get('/sw.js');
    expect(worker.headers()['cache-control']).toContain('no-cache');

    // Offline: the page opens from the kept shell and the app starts (its data calls then fail
    // and it shows its own screens, which is the app's job, not the browser's).
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#root')).not.toBeEmpty();
    await expect(page).toHaveTitle(/Ahmedabad University Sports Booking/);
    await expect(page.getByRole('heading', { level: 1, name: /^Book a court/ })).toBeVisible();
    await context.setOffline(false);
  });

  test('is an installable web app: manifest, icons and a theme colour', async ({ page }) => {
    await page.goto('/login');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBeTruthy();
    const manifest = (await (await page.request.get(href!)).json()) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      scope: string;
      icons: { src: string; sizes: string; purpose: string }[];
    };
    // The home-screen name never shortens the University to "AU" (owner, 22 Dec 2026).
    expect(manifest.name).toBe('Ahmedabad University Sports Booking');
    expect(`${manifest.name} ${manifest.short_name}`).not.toMatch(/(^|[^A-Za-z])AU([^A-Za-z]|$)/);
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    );
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok()).toBe(true);
  });
});
