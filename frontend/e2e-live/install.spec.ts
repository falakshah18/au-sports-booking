import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  artefact,
  expect,
  LIVE_URL,
  openPage,
  PUBLIC_PAGES,
  test,
  waitForGoogleButton,
} from './support/live';

/**
 * Installability. Chromium: Chrome's own verdict over CDP (Page.getInstallabilityErrors and
 * Page.getAppManifest) once the worker controls the page, and the sign-in footer's "Install the
 * app" link, which appears only after `beforeinstallprompt`. Chrome withholds that event until the
 * visitor has engaged with the page, so this test launches its own Chromium with
 * --bypass-app-banner-engagement-checks (a real visitor gets it after a tap and ~30 s).
 * WebKit (every iOS browser): no install API exists, so the page must carry the iOS meta and icon,
 * and (owner requirement, NakNav pattern) show Add-to-Home-Screen steps.
 */
const login = PUBLIC_PAGES[0];

test('chromium: Chrome reports no installability errors and the Install link appears', async ({
  playwright,
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== 'chromium',
    'beforeinstallprompt and CDP installability exist only in Chromium',
  );
  // Its own browser launch plus two page loads and the worker install.
  test.setTimeout(180_000);
  const use = testInfo.project.use;
  // A persistent profile: Chrome never offers installation in an incognito (off-the-record)
  // context, which is what browser.newContext() gives. A short path: under Playwright's long
  // test-results folder Windows' 260-character limit breaks the profile's service-worker storage
  // and navigator.serviceWorker.ready never settles.
  const profile = mkdtempSync(join(tmpdir(), 'pwl-'));
  const context = await playwright.chromium.launchPersistentContext(profile, {
    // Playwright's default headless Chromium is the "headless shell", which has no web-app
    // install system and so never fires beforeinstallprompt; the 'chromium' channel runs the
    // full browser in new headless mode. Branded channels (chrome, msedge) are full already.
    channel: use.channel ?? 'chromium',
    args: ['--bypass-app-banner-engagement-checks'],
    baseURL: LIVE_URL,
    viewport: use.viewport,
    userAgent: use.userAgent,
    deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    serviceWorkers: 'allow',
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.addInitScript(() => {
      window.addEventListener('beforeinstallprompt', () => {
        (window as unknown as { __bip: number }).__bip = Date.now();
      });
    });
    await openPage(page, login);
    const ready = await page.evaluate(() =>
      Promise.race([
        navigator.serviceWorker.ready.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 30_000)),
      ]),
    );
    expect(ready, 'navigator.serviceWorker.ready within 30 s').toBe(true);
    await page.reload();
    await expect(login.ready(page)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true);

    const cdp = await context.newCDPSession(page);
    const installability = await cdp.send('Page.getInstallabilityErrors');
    const manifest = (await cdp.send('Page.getAppManifest')) as {
      url: string;
      errors: { message: string; critical: number }[];
    };
    const bip = await expect
      .poll(() => page.evaluate(() => (window as unknown as { __bip?: number }).__bip ?? 0), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0)
      .then(
        () => true,
        () => false,
      );
    const installLink = page.getByRole('button', { name: 'Install the app' });
    const linkVisible = await installLink.isVisible();
    // After the reload the page runs under the worker; Google's button must still appear.
    const googleButtonUnderWorker = await waitForGoogleButton(page);
    artefact(
      testInfo,
      'install.chromium.json',
      JSON.stringify(
        {
          installability,
          manifestErrors: manifest.errors,
          manifestUrl: manifest.url,
          beforeinstallprompt: bip,
          linkVisible,
          googleButtonUnderWorker,
        },
        null,
        2,
      ),
    );
    await page.screenshot({ path: artefact(testInfo, 'login.install-link.png') });
    expect(installability.installabilityErrors).toEqual([]);
    expect(manifest.errors.filter((e) => e.critical)).toEqual([]);
    expect(bip, 'beforeinstallprompt fired').toBe(true);
    await expect(installLink).toBeVisible();
    expect.soft(googleButtonUnderWorker, 'Google button under the service worker').toBe('iframe');
    testInfo.annotations.push({
      type: 'manifest warnings',
      description: manifest.errors.map((e) => e.message).join(' | ') || 'none',
    });
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('iOS: home-screen icon, title and full-screen meta are present', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'iOS/iPadOS specifics (WebKit projects only)');
  await openPage(page, login);
  const touchIcon = page.locator('link[rel="apple-touch-icon"]');
  await expect(touchIcon).toHaveAttribute('sizes', '180x180');
  const href = (await touchIcon.getAttribute('href'))!;
  const icon = await page.request.get(href);
  expect(icon.status()).toBe(200);
  const png = await icon.body();
  // PNG IHDR: width and height are big-endian at bytes 16 and 20.
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([180, 180]);
  expect(await page.getAttribute('meta[name="apple-mobile-web-app-title"]', 'content')).toBe(
    'Sports Booking',
  );
  expect(await page.getAttribute('meta[name="viewport"]', 'content')).toContain(
    'viewport-fit=cover',
  );
});

test('iOS: the sign-in page explains how to add the app to the Home Screen (owner requirement)', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== 'webkit' || !testInfo.project.use.isMobile,
    'iPhone/iPad projects only',
  );
  test.skip(
    testInfo.project.name !== 'iphone-15-pro',
    'one iPhone is enough for a missing-feature check',
  );
  await openPage(page, login);
  // The popup itself, with its one line of steps (e2e/install-popup.spec.ts checks the same). The
  // footer's "Install the app" button is on the page either way, so text alone proves nothing: a
  // popup that never opens, or opens hidden or empty, must fail here. It waits about 4 s first.
  const popup = page.getByRole('dialog', { name: 'Install the app' });
  await expect(popup, 'the iOS install popup opens by itself').toBeVisible({ timeout: 15_000 });
  await expect(popup.getByText('Tap Share, then Add to Home Screen.')).toBeVisible();
  await page.screenshot({ path: artefact(testInfo, 'login.ios-install-hint.png') });
});
