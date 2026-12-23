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
 */
const [login, privacy, notFound] = PUBLIC_PAGES;

// Deep links on the engines/devices that differ (desktop x3, one iPhone, one Android).
const ROUTE_PROJECTS = /^(desktop-chrome|desktop-firefox|desktop-safari|iphone-15-pro|pixel-7)$/;

test.describe('protected deep links', () => {
  for (const path of PROTECTED_ROUTES) {
    test(`${path} → /login?next=…`, async ({ page }, testInfo) => {
      test.skip(
        !ROUTE_PROJECTS.test(testInfo.project.name),
        'deep links run on 5 representative projects',
      );
      await page.goto(path);
      await expect(page).toHaveURL(
        (url) => url.pathname === '/login' && url.searchParams.get('next') === path,
        { timeout: 30_000 },
      );
      await expect(login.ready(page)).toBeVisible();
    });
  }
});

test('the start page sends a signed-out visitor to sign in', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(login.ready(page)).toBeVisible();
});

test('an unsafe ?next= is ignored (no open redirect) and the page still renders', async ({
  page,
}, testInfo) => {
  test.skip(!ROUTE_PROJECTS.test(testInfo.project.name), 'runs on 5 representative projects');
  for (const next of [
    '//evil.example',
    'https://evil.example',
    '/\\evil.example',
    '/%2F%2Fevil.example',
  ]) {
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await expect(login.ready(page)).toBeVisible();
    expect(new URL(page.url()).host).toBe(new URL(testInfo.project.use.baseURL!).host);
  }
});

test('unknown path: the app’s own not-found page, and "Go to the home page" leads to sign-in', async ({
  page,
}, testInfo) => {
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

test('unknown file under /assets/ is a real 404, not the app page', async ({ request }) => {
  const response = await request.get('/assets/does-not-exist-live-check.js');
  expect(response.status()).toBe(404);
});

test('sign-in footer: help links are correct and Privacy opens the notice, Back returns', async ({
  page,
}, testInfo) => {
  await openPage(page, login);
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
  await page.getByRole('link', { name: /back/i }).first().click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(login.ready(page)).toBeVisible();
});

test('privacy notice: loads the published text and every link in it is well-formed', async ({
  page,
}) => {
  await openPage(page, privacy);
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
});

test('browser back/forward between sign-in and privacy keeps working', async ({ page }) => {
  await openPage(page, login);
  await page.getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(privacy.ready(page)).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(login.ready(page)).toBeVisible();
  await page.goForward();
  await expect(privacy.ready(page)).toBeVisible();
});
