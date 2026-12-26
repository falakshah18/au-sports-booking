import { artefact, expect, openPage, PUBLIC_PAGES, test } from './support/live';

/**
 * ADR-015 on the live site: the service worker registers, takes control, keeps the app shell and
 * never an /api/ answer, and the app opens offline. Playwright observes service workers and offline
 * mode reliably only in Chromium; on Firefox and WebKit the registration itself is still checked.
 *
 * The only spec that lets the worker in (every other live spec blocks it, support/live.ts): each
 * fresh context here installs it and precaches the shell, so it runs on one project per engine
 * (playwright.live.config.ts) and each test is one visit.
 */
test.use({ serviceWorkers: 'allow' });

const login = PUBLIC_PAGES[0];

test('manifest and theme colour are linked from the page', async ({ request }) => {
  // The app shell is one static index.html: read its head as served, no browser needed.
  const html = await (await request.get(login.path)).text();
  // Quotes optional, attributes in any order (as a minifier might leave them).
  const tag = (name: string, value: string) =>
    new RegExp(`<${name}\\b[^>]*\\b${value}[^>]*>`, 'i').exec(html)?.[0] ?? '';
  const attribute = (element: string, name: string) =>
    new RegExp(`\\b${name}=["']?([^"'\\s>]+)`, 'i').exec(element)?.[1];
  const href = attribute(tag('link', `rel=["']?manifest\\b`), 'href');
  expect(href).toBe('/manifest.webmanifest');
  const theme = attribute(tag('meta', `name=["']?theme-color\\b`), 'content');
  expect(theme).toMatch(/^#[0-9a-f]{6}$/i);
  const response = await request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/application\/manifest\+json/);
});

test('service worker registers and controls the page after a reload', async ({
  page,
  browserName,
}, testInfo) => {
  await openPage(page, login);
  const supported = await page.evaluate(
    () => 'serviceWorker' in navigator && window.isSecureContext,
  );
  expect(supported, 'serviceWorker in navigator on a secure origin').toBe(true);
  const registration = await page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
    ]);
    return reg ? { scope: reg.scope, script: reg.active?.scriptURL ?? null } : null;
  });
  testInfo.annotations.push({ type: 'registration', description: JSON.stringify(registration) });
  if (browserName !== 'chromium' && registration === null) {
    test.skip(
      true,
      `${browserName}: navigator.serviceWorker.ready did not settle in Playwright's build (capability note)`,
    );
  }
  expect(registration, 'navigator.serviceWorker.ready').not.toBeNull();
  expect(new URL(registration!.scope).pathname).toBe('/');
  expect(registration!.script).toMatch(/\/sw\.js$/);
  await page.reload();
  await expect(login.ready(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null), {
      timeout: 15_000,
    })
    .toMatch(/\/sw\.js$/);
});

test('offline: the app shell reopens from the cache, API calls are never cached, and a page never opened shows the app’s own screen', async ({
  page,
  context,
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== 'chromium',
    'Playwright emulates offline + service workers reliably only in Chromium',
  );
  await openPage(page, login);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // Wait until every built file the page loaded is kept (the page posts KEEP to the worker).
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const loaded = performance
            .getEntriesByType('resource')
            .map((e) => e.name)
            .filter((u) => u.startsWith(`${location.origin}/assets/`));
          const names = (await caches.keys()).filter((n) => n.startsWith('au-sports-'));
          if (names.length !== 1) return -1;
          const cache = await caches.open(names[0]);
          let missing = 0;
          for (const url of loaded) if (!(await cache.match(url, { ignoreVary: true }))) missing++;
          return missing;
        }),
      // The worker copies the files after install; on a loaded test PC that took over 20 s once.
      { timeout: 45_000 },
    )
    .toBe(0);
  const kept = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys())
        out.push(`${name} ${new URL(request.url).pathname}`);
    }
    return out;
  });
  artefact(testInfo, 'pwa.cache.json', JSON.stringify(kept, null, 2));
  expect(kept.some((k) => k.endsWith(' /index.html'))).toBe(true);
  expect(
    kept.filter((k) => / \/api(\/|$)/.test(k)),
    'no /api/ answers in any cache',
  ).toEqual([]);
  expect(
    kept.filter((k) => !k.startsWith('au-sports-')),
    'only the app cache',
  ).toEqual([]);
  // The worker controls the page from the next load on.
  await page.reload();
  await expect(login.ready(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);

  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle(/Ahmedabad University Sports Booking|Sign in/);
    await expect(login.ready(page)).toBeVisible({ timeout: 20_000 });
    // An API call made offline fails instead of being answered from a cache.
    const api = await page.evaluate(() =>
      fetch('/api/v1/health', { cache: 'no-store' }).then(
        (r) => `answered ${r.status}`,
        (e: unknown) => `failed ${String(e)}`,
      ),
    );
    expect(api).toMatch(/^failed/);
    await page.screenshot({ path: artefact(testInfo, 'login.offline.png') });

    // /privacy's lazy chunk was never loaded, so it is not in the cache: the app (not Chrome's
    // dinosaur page) must still answer.
    await page.goto('/privacy', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3_000);
    await page.screenshot({ path: artefact(testInfo, 'privacy.offline-first-visit.png') });
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300);
    testInfo.annotations.push({ type: 'offline /privacy shows', description: text });
    await expect(page.locator('#root')).not.toBeEmpty();
    expect(text).not.toMatch(/ERR_INTERNET_DISCONNECTED|No internet/i);
  } finally {
    await context.setOffline(false);
  }
});
