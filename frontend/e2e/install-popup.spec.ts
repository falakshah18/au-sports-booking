import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { waitForAnimations } from './helpers/a11y';

/*
 * The "Install the app" popup (src/features/install) in a real browser.
 *
 * Two ways to run it:
 * - `pnpm e2e` (the Docker stack, playwright.config.ts): /login on desktop Chrome and the iPhone
 *   (WebKit) project.
 * - `pnpm e2e:mocks` (`pnpm dev:mocks`, playwright.mocks.config.ts): an Android phone (Chromium) and
 *   an iPhone (WebKit), also signed in as mock users for the student home and a staff page.
 *
 * Chromium stands in for Chrome on Android: a synthetic `beforeinstallprompt` (the real one needs
 * an installable origin and the browser's own heuristics) whose prompt() calls are counted.
 * WebKit stands in for Safari on iOS, which has no install API: the popup shows written steps.
 * The rules (owner, 22 Dec 2026): never in the installed app; in the browser, on the sign-in page
 * every visit and once per browser session on the first home page after sign-in.
 * Page scripts are functions (the stack's CSP refuses string evaluation) with the few browser
 * members they use typed locally: the e2e project has no DOM types.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const DELAY_MS = 4000;
const SHOTS = process.env.E2E_SHOTS_DIR;
const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;

/** The browser members the page scripts below use. */
interface PageWindow {
  __prompts?: number;
  localStorage: { getItem: (key: string) => string | null };
  sessionStorage: { getItem: (key: string) => string | null };
  Event: new (type: string, init: { cancelable: boolean }) => { defaultPrevented: boolean };
  dispatchEvent: (event: unknown) => boolean;
  document: {
    activeElement: { tagName: string } | null;
    documentElement: {
      scrollWidth: number;
      clientWidth: number;
      dir: string;
      style: { fontSize: string };
    };
  };
}

/** Fire `beforeinstallprompt` whose prompt() calls are counted in `window.__prompts`. */
function fireInstallEvent(page: Page, outcome: 'accepted' | 'dismissed') {
  return page.evaluate((choice) => {
    const win = globalThis as unknown as PageWindow;
    win.__prompts ??= 0;
    const event = Object.assign(new win.Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => {
        win.__prompts = (win.__prompts ?? 0) + 1;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: choice, platform: 'web' }),
    });
    win.dispatchEvent(event);
    return event.defaultPrevented;
  }, outcome);
}

const promptsCalled = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as PageWindow).__prompts ?? 0);

const sheetOf = (page: Page) =>
  page.getByRole('dialog', { name: 'Install Ahmedabad University Sports Booking' });

async function open(page: Page, path: string, persona = 'signed_out') {
  // Mock persona for `pnpm dev:mocks` (ignored by the real stack).
  await page.addInitScript(`localStorage.setItem('au-mock-persona', '${persona}')`);
  await page.goto(path);
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
}

/** The card sits inside the screen and the page does not scroll sideways because of it. */
async function expectInsideViewport(page: Page, sheet: Locator) {
  const box = (await sheet.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
  const overflow = await page.evaluate(() => {
    const root = (globalThis as unknown as PageWindow).document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The card never covers the sign-in button (on /login it sits at the top on phones). */
async function expectSignInButtonFree(page: Page, sheet: Locator) {
  const button = page.getByRole('button', { name: /Continue with Google/ }).first();
  // The Docker stack blocks Google's script in these tests: no button to check there.
  if ((await button.count()) === 0) return;
  const a = (await sheet.boundingBox())!;
  const b = (await button.boundingBox())!;
  const overlap =
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlap).toBe(false);
}

/** No serious or critical axe issue inside the popup (the page around it has its own spec). */
async function expectAccessible(page: Page) {
  await waitForAnimations(page);
  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"][aria-modal="false"]')
    .analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.failureSummary).join(' | ')}`),
  ).toEqual([]);
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.beforeEach(async ({ context }) => {
  await context.route(GOOGLE, (route) => route.abort('blockedbyclient'));
});

test.describe('Android and desktop Chrome (beforeinstallprompt)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium stands in for Chrome');

  test('appears a few seconds after the sign-in page opens; one tap installs', async ({
    page,
  }, testInfo) => {
    await open(page, '/login');
    expect(await fireInstallEvent(page, 'accepted')).toBe(true);
    const sheet = sheetOf(page);
    await expect(sheet).toBeHidden();
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
    await expect(sheet).toHaveAttribute('aria-modal', 'false');
    await expect(
      sheet.getByText('Get the best experience by adding the app to your home screen.'),
    ).toBeVisible();
    // It never takes focus away from the page.
    const focused = await page.evaluate(
      () => (globalThis as unknown as PageWindow).document.activeElement?.tagName ?? '',
    );
    expect(focused).not.toBe('BUTTON');
    await expectInsideViewport(page, sheet);
    await expectAccessible(page);
    await expectSignInButtonFree(page, sheet);
    await shot(page, `android-login-${testInfo.project.name}`);
    await sheet.getByRole('button', { name: 'Install' }).click();
    await expect(sheet).toBeHidden();
    expect(await promptsCalled(page)).toBe(1);
  });

  test('"Later" hides it for this visit; the sign-in page asks again after a reload', async ({
    page,
  }) => {
    await open(page, '/login');
    await fireInstallEvent(page, 'dismissed');
    const sheet = sheetOf(page);
    await sheet.getByRole('button', { name: 'Later' }).click({ timeout: DELAY_MS + 6_000 });
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(DELAY_MS + 1_000);
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await fireInstallEvent(page, 'dismissed');
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
  });

  test('the installed app never shows it, and remembers it is installed for the browser', async ({
    page,
  }) => {
    // Chromium cannot open a page as an installed app: answer display-mode: standalone instead.
    await page.addInitScript(() => {
      const win = globalThis as unknown as {
        matchMedia: (query: string) => { matches: boolean };
      };
      const real = win.matchMedia.bind(globalThis);
      win.matchMedia = (query: string) =>
        query === '(display-mode: standalone)' ? { ...real(query), matches: true } : real(query);
    });
    await open(page, '/login');
    await fireInstallEvent(page, 'accepted');
    await page.waitForTimeout(DELAY_MS + 2_000);
    await expect(sheetOf(page)).toBeHidden();
    const remembered = await page.evaluate(() =>
      (globalThis as unknown as PageWindow).localStorage.getItem('install-app-installed'),
    );
    expect(remembered).toBe('1');
  });

  test('Escape closes it', async ({ page }) => {
    await open(page, '/login');
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  for (const [name, size, setup] of [
    ['320px wide', { width: 320, height: 640 }, null],
    ['a landscape phone', { width: 844, height: 390 }, null],
    ['200% text', { width: 390, height: 844 }, 'zoom'],
    ['right-to-left', { width: 390, height: 844 }, 'rtl'],
  ] as const) {
    test(`stays on screen and usable at ${name}`, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page, '/login');
      if (setup) {
        await page.evaluate((change) => {
          const root = (globalThis as unknown as PageWindow).document.documentElement;
          if (change === 'zoom') root.style.fontSize = '200%';
          else root.dir = 'rtl';
        }, setup);
      }
      await fireInstallEvent(page, 'accepted');
      const sheet = sheetOf(page);
      await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
      await waitForAnimations(page);
      await expectInsideViewport(page, sheet);
      const install = sheet.getByRole('button', { name: 'Install' });
      // Reachable: scrolled into view inside the card if the card is taller than the screen.
      await install.scrollIntoViewIfNeeded();
      await expect(install).toBeInViewport();
      if (name === '320px wide') await expectSignInButtonFree(page, sheet);
      await shot(page, `android-login-${name.replace(/\W+/g, '-')}`);
    });
  }

  test('shows on the student home above the bottom tabs, and steps aside for a booking', async ({
    page,
  }) => {
    test.skip(!MOCKS, 'Needs a signed-in student: the mock backend');
    await open(page, '/book', 'student_approved');
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
    await waitForAnimations(page);
    await shot(page, 'android-book');
    const tabs = page.getByRole('navigation').last();
    if (await tabs.isVisible()) {
      const sheetBox = (await sheet.boundingBox())!;
      const tabsBox = (await tabs.boundingBox())!;
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(tabsBox.y + 0.5);
    }
    await page
      .getByRole('button', { name: /, Free, .*book the whole court/ })
      .first()
      .click();
    await expect(page.getByRole('dialog', { name: 'Book this court?' })).toBeVisible();
    await expect(sheet).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeVisible();
  });

  test('after sign-in it asks once per browser session: a reload does not bring it back', async ({
    page,
  }) => {
    test.skip(!MOCKS, 'Needs a signed-in student: the mock backend');
    await open(page, '/book', 'student_approved');
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await sheet.getByRole('button', { name: 'Later' }).click({ timeout: DELAY_MS + 6_000 });
    const shown = await page.evaluate(() =>
      (globalThis as unknown as PageWindow).sessionStorage.getItem(
        'install-prompt-shown-this-session',
      ),
    );
    expect(shown).toBe('1');
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await fireInstallEvent(page, 'accepted');
    await page.waitForTimeout(DELAY_MS + 2_000);
    await expect(sheet).toBeHidden();
  });

  test('staff: never on working pages, once on the staff home', async ({ page }) => {
    test.skip(!MOCKS, 'Needs a signed-in admin: the mock backend');
    await open(page, '/admin/today', 'admin');
    await fireInstallEvent(page, 'accepted');
    await page.waitForTimeout(DELAY_MS + 2_000);
    await expect(sheetOf(page)).toBeHidden();
    await page.goto('/admin');
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await fireInstallEvent(page, 'accepted');
    await expect(sheetOf(page)).toBeVisible({ timeout: DELAY_MS + 6_000 });
    await waitForAnimations(page);
    await expectInsideViewport(page, sheetOf(page));
  });
});

test.describe('iPhone and iPad (no install API: the steps)', () => {
  test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');

  test('the sign-in page shows the Add to Home Screen steps after a few seconds', async ({
    page,
  }, testInfo) => {
    await open(page, '/login');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
    const steps = sheet.getByRole('listitem');
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(0)).toContainText('Tap Share');
    await expect(steps.nth(1)).toContainText('Add to Home Screen');
    await expect(steps.nth(2)).toContainText('Tap Add');
    await expect(sheet.getByRole('button', { name: 'Install' })).toHaveCount(0);
    await expectInsideViewport(page, sheet);
    await expectAccessible(page);
    await expectSignInButtonFree(page, sheet);
    await shot(page, `iphone-login-${testInfo.project.name}`);
    await sheet.getByRole('button', { name: 'Got it' }).click();
    await expect(sheet).toBeHidden();
    // "Install the app" in the footer brings the steps back at once.
    await page.getByRole('button', { name: 'Install the app' }).click();
    await expect(sheet).toBeVisible();
  });

  test('the student home shows them too, above the bottom tabs', async ({ page }) => {
    test.skip(!MOCKS, 'Needs a signed-in student: the mock backend');
    await open(page, '/book', 'student_approved');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
    await waitForAnimations(page);
    await expectInsideViewport(page, sheet);
    await shot(page, 'iphone-book');
  });

  test('never shows in the installed app (opened from the home screen)', async ({ page }) => {
    await page.addInitScript(
      "Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true })",
    );
    await open(page, '/login');
    await page.waitForTimeout(DELAY_MS + 2_000);
    await expect(sheetOf(page)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Install the app' })).toHaveCount(0);
  });

  test('Safari asks again on the next visit to sign-in (it cannot see the home-screen app)', async ({
    page,
  }) => {
    await open(page, '/login');
    const sheet = sheetOf(page);
    await sheet.getByRole('button', { name: 'Got it' }).click({ timeout: DELAY_MS + 6_000 });
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await expect(sheet).toBeVisible({ timeout: DELAY_MS + 6_000 });
  });
});
