import { closeInstallCardIfItShows } from './support/installCard';
import {
  artefact,
  expect,
  openPage,
  PROTECTED_ROUTES,
  PUBLIC_PAGES,
  settle,
  test,
} from './support/live';

/**
 * Routing for a signed-out visitor, and every control on the public pages that does not sign in:
 * protected deep links land on /login?next=<path>, the start page goes to sign-in, an unknown path
 * shows the app's own "can't find" page, and the footer, back and home links work.
 *
 * Runs on one project per engine family that differs here (playwright.live.config.ts: desktop
 * Chrome, desktop Firefox, iPhone 15 Pro), and each test is one visit: later pages in a visit come
 * from the browser's cache, so the whole file costs about 105 requests to the site per project
 * (measured 25 Dec 2026 against a local copy with Firebase's cache headers: 125 when each check
 * was its own visit; every deep link also fetches its own page's code before it is sent on).
 */
const [login, privacy, notFound] = PUBLIC_PAGES;

test('signed out, in one visit: the start page and every protected deep link go to sign in, an unsafe ?next= is ignored, an unknown path shows the app’s not-found page', async ({
  page,
}, testInfo) => {
  await test.step('the start page sends a signed-out visitor to sign in', async () => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
    await expect(login.ready(page)).toBeVisible();
  });
  for (const path of PROTECTED_ROUTES) {
    await test.step(`${path} → /login?next=…`, async () => {
      await page.goto(path);
      await expect
        .soft(page, `${path} lands on /login?next=${path}`)
        .toHaveURL((url) => url.pathname === '/login' && url.searchParams.get('next') === path, {
          timeout: 30_000,
        });
      await expect.soft(login.ready(page), `${path}: the sign-in page renders`).toBeVisible();
    });
  }
  await test.step('an unsafe ?next= is ignored (no open redirect) and the page still renders', async () => {
    for (const next of [
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
      '/%2F%2Fevil.example',
    ]) {
      await page.goto(`/login?next=${encodeURIComponent(next)}`);
      await expect.soft(login.ready(page), `?next=${next}: the sign-in page renders`).toBeVisible();
      expect
        .soft(new URL(page.url()).host, `?next=${next}: stays on the site`)
        .toBe(new URL(testInfo.project.use.baseURL!).host);
    }
  });
  await test.step('unknown path: the app’s own not-found page, and "Go to the home page" leads to sign-in', async () => {
    const response = await page.goto(notFound.path);
    // Firebase Hosting rewrites every extension-less path to index.html, so this is a soft 404.
    testInfo.annotations.push({
      type: 'http status of unknown route',
      description: String(response?.status()),
    });
    await expect(notFound.ready(page)).toBeVisible({ timeout: 30_000 });
    // Renamed from "Go to home" in #354 (also on the error page).
    await page.getByRole('link', { name: 'Go to the home page', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  });
});

test('unknown file under /assets/ is a real 404, not the app page', async ({ request }) => {
  const response = await request.get('/assets/does-not-exist-live-check.js');
  expect(response.status()).toBe(404);
});

test('sign-in footer: help links are correct; Privacy opens the notice, whose links are well-formed; browser back/forward and the Back link return', async ({
  page,
  browserName,
}, testInfo) => {
  await openPage(page, login);
  // T2: where the install card shows by itself (iPhone, iPad) it slides up over the footer about
  // 4 s after the page opens; close it first, so the tap on Privacy never lands on it.
  const card = await closeInstallCardIfItShows(page, {
    browserName,
    isMobile: testInfo.project.use.isMobile,
  });
  testInfo.annotations.push({ type: 'install card before the footer taps', description: card });

  const tel = page.getByRole('link', { name: /079 6191 1001/ });
  await expect(tel).toHaveAttribute('href', 'tel:+917961911001');
  await expect(page.getByRole('link', { name: 'sports@ahduni.edu.in' })).toHaveAttribute(
    'href',
    'mailto:sports@ahduni.edu.in',
  );
  const sports = page.getByRole('link', { name: 'Sports at Ahmedabad University' });
  await expect(sports).toHaveAttribute('target', '_blank');
  await expect(sports).toHaveAttribute('rel', /noopener/);
  await expect(sports).toHaveAttribute('href', /^https:\/\/ahduni\.edu\.in\//);
  // No text says "AU" for the University (owner rule, 22 Dec 2026).
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/(^|[^A-Za-z])AU([^A-Za-z]|$)/);

  await page.getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(privacy.ready(page)).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/privacy$/);
  await settle(page);
  await page.screenshot({ path: artefact(testInfo, 'privacy.from-login.png'), fullPage: true });

  // The notice loads the published text, and every link in it is well-formed.
  await expect(page.getByText(/Last updated/)).toBeVisible();
  const hrefs = await page.locator('main a[href]').evaluateAll((links) =>
    links.map((a) => ({
      href: a.getAttribute('href') ?? '',
      target: a.getAttribute('target'),
      rel: a.getAttribute('rel'),
    })),
  );
  for (const link of hrefs) {
    expect(link.href).toMatch(/^(\/|https:\/\/|mailto:|tel:)/);
    if (link.target === '_blank') expect(link.rel ?? '').toMatch(/noopener/);
  }

  // The browser's own back and forward keep working between the two pages.
  await page.goBack();
  await expect(login.ready(page)).toBeVisible();
  await page.goForward();
  await expect(privacy.ready(page)).toBeVisible();

  // And the notice's own Back link returns to sign-in.
  await page.getByRole('link', { name: /back/i }).first().click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(login.ready(page)).toBeVisible();
});
