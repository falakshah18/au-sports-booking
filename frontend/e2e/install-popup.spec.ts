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
 * WebKit stands in for Safari on iOS, which has no install API: the popup shows one line saying
 * what to tap. The rules (owner, 22 Dec 2026): never in the installed app; in the browser, on the
 * sign-in page every visit and once per browser session on the first home page after sign-in.
 * The look (owner, 23 Dec 2026): small and at the bottom of the screen, like naknav.in's.
 * Where it may show by itself (never over the sign-in button, LB-1): install-keep-clear.spec.ts.
 * Page scripts are functions (the stack's CSP refuses string evaluation) with the few browser
 * members they use typed locally: the e2e project has no DOM types.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const DELAY_MS = 4000;
/**
 * How long a card that should show may take: its 4 s delay, then its code, loaded only then (a
 * cold dev server compiles it on that first request). A busy machine took over 10 s (25 Dec 2026,
 * as in install-keep-clear.spec.ts); a longer wait costs nothing when the card shows on time.
 */
const SHOWS_WITHIN = DELAY_MS + 20_000;
const SHOTS = process.env.E2E_SHOTS_DIR;
const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;
/** The tallest the card may be at a phone's width and normal text size (owner: "too big"). */
const MAX_HEIGHT = { prompt: 120, steps: 150 } as const;

/** The browser members the page scripts below use. */
interface PageWindow {
  __prompts?: number;
  localStorage: { getItem: (key: string) => string | null };
  sessionStorage: { getItem: (key: string) => string | null };
  Event: new (type: string, init: { cancelable: boolean }) => { defaultPrevented: boolean };
  dispatchEvent: (event: unknown) => boolean;
  getComputedStyle: (element: unknown) => { getPropertyValue: (name: string) => string };
  document: {
    activeElement: { tagName: string } | null;
    querySelectorAll: (selector: string) => ArrayLike<{
      setAttribute: (name: string, value: string) => void;
      removeAttribute: (name: string) => void;
    }>;
    documentElement: {
      scrollWidth: number;
      clientWidth: number;
      dir: string;
      style: { fontSize: string };
    };
  };
}

/** The members of an element the page scripts below use. */
interface PageElement {
  scrollIntoView: (options: { block: string }) => void;
  parentElement: { scrollTop: number; scrollHeight: number } | null;
  textContent: string | null;
  querySelector: (selector: string) => PageElement | null;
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

const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Install the app' });

async function open(page: Page, path: string, persona = 'signed_out') {
  // Mock persona for `pnpm dev:mocks` (ignored by the real stack).
  await page.addInitScript(`localStorage.setItem('au-mock-persona', '${persona}')`);
  await page.goto(path);
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
}

/** The slot the sign-in page marks as its primary action: the box the card keeps clear (LB-1). */
const KEEP_CLEAR = 'data-install-card-keep-clear';
/** The same slot after `withoutKeepClear`: still found by the checks, ignored by the card. */
const KEEP_CLEAR_OFF = 'data-e2e-keep-clear-off';

/**
 * The sign-in page marks its Google button so the card never covers it (LB-1): on a phone held
 * sideways and with large text the card then does not show by itself there
 * (install-keep-clear.spec.ts checks that). The card's own layout at those sizes still matters
 * (asked for from the footer on an iPhone, and on pages with nothing to keep clear, like the
 * student home), so it is checked here with the mark taken off before the card is due. The slot
 * keeps a mark of the tests' own, so expectSignInButtonFree still measures it.
 */
async function withoutKeepClear(page: Page) {
  await page.evaluate(
    ([on, off]) => {
      const marked = (globalThis as unknown as PageWindow).document.querySelectorAll(`[${on}]`);
      for (const element of Array.from(marked)) {
        element.setAttribute(off, '');
        element.removeAttribute(on);
      }
    },
    [KEEP_CLEAR, KEEP_CLEAR_OFF] as const,
  );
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

/**
 * At the bottom of the screen: its bottom edge within 24px of the screen's, or just above the
 * bottom tabs (a gap under 28px) on pages that have them.
 */
async function expectAtBottom(page: Page, sheet: Locator) {
  const box = (await sheet.boundingBox())!;
  const viewport = page.viewportSize()!;
  const bottom = box.y + box.height;
  const tabs = page.locator('[data-bottom-tabs]');
  if ((await tabs.count()) > 0 && (await tabs.isVisible())) {
    const bar = (await tabs.boundingBox())!;
    if (bar.y + bar.height >= viewport.height - 1) {
      expect(bottom).toBeLessThanOrEqual(bar.y + 0.5);
      expect(bar.y - bottom).toBeLessThan(28);
      return;
    }
  }
  expect(viewport.height - bottom).toBeGreaterThanOrEqual(-0.5);
  expect(viewport.height - bottom).toBeLessThanOrEqual(24.5);
}

async function expectHeightAtMost(sheet: Locator, max: number) {
  const box = (await sheet.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(max);
}

const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The card never hides the sign-in button for good: scrolled into view the way the browser does it
 * for a focused control (the page's scroll padding keeps it above the card), it is clear of it.
 * "The button" is the slot the page marks for it, as install-keep-clear.spec.ts measures it: it
 * holds Google's button, the mock button (`pnpm e2e:mocks`) or, where Google's script is blocked
 * (the Docker stack), "Try again" in the same place. Until 25 Dec 2026 this looked for Google's
 * own button, found none on the stack and checked nothing; a page without the slot now fails.
 */
async function expectSignInButtonFree(page: Page, sheet: Locator) {
  const slot = page.locator(`[${KEEP_CLEAR}], [${KEEP_CLEAR_OFF}]`);
  // On the page from the start: a short wait, so a page without it fails quickly.
  await expect(slot, 'the sign-in page marks its sign-in slot').toHaveCount(1, { timeout: 5_000 });
  await expect(slot, 'the sign-in slot is drawn').toBeVisible();
  await slot.evaluate((el) => (el as unknown as PageElement).scrollIntoView({ block: 'nearest' }));
  const box = (await slot.boundingBox())!;
  expect(box.height, 'the sign-in slot has a size').toBeGreaterThan(0);
  expect(overlaps((await sheet.boundingBox())!, box), 'the card covers the sign-in slot').toBe(
    false,
  );
}

/** The sign-in page scrolls far enough that its last link (Privacy) ends above the card. */
async function expectFooterReachable(page: Page, sheet: Locator) {
  await page.locator('main#main').evaluate((main) => {
    const scroller = (main as unknown as PageElement).parentElement!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  const privacy = page.getByRole('link', { name: 'Privacy' });
  expect(overlaps((await sheet.boundingBox())!, (await privacy.boundingBox())!)).toBe(false);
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

  test('a small card at the bottom a few seconds after sign-in opens; one tap installs', async ({
    page,
  }, testInfo) => {
    await open(page, '/login');
    expect(await fireInstallEvent(page, 'accepted')).toBe(true);
    const sheet = sheetOf(page);
    await expect(sheet).toBeHidden();
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    await expect(sheet).toHaveAttribute('aria-modal', 'false');
    await expect(sheet.getByText('Book faster from your home screen.')).toBeVisible();
    await expect(sheet.getByRole('button')).toHaveCount(2);
    // It never takes focus away from the page.
    const focused = await page.evaluate(
      () => (globalThis as unknown as PageWindow).document.activeElement?.tagName ?? '',
    );
    expect(focused).not.toBe('BUTTON');
    await waitForAnimations(page);
    await expectInsideViewport(page, sheet);
    await expectAtBottom(page, sheet);
    await expectHeightAtMost(sheet, MAX_HEIGHT.prompt);
    await expectAccessible(page);
    await shot(page, `android-login-${testInfo.project.name}`);
    await expectSignInButtonFree(page, sheet);
    await expectFooterReachable(page, sheet);
    await sheet.getByRole('button', { name: 'Install' }).click();
    await expect(sheet).toBeHidden();
    expect(await promptsCalled(page)).toBe(1);
  });

  test('"Install the app" fills a slot the footer already kept, so nothing moves when the offer comes (28 Dec 2026 CLS)', async ({
    page,
  }) => {
    await open(page, '/login');
    await page.evaluate(
      () =>
        (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document
          .fonts.ready,
    );
    const box = (selector: string) =>
      page.evaluate((s) => {
        const doc = (
          globalThis as unknown as {
            document: {
              querySelector: (q: string) => {
                getBoundingClientRect: () => {
                  x: number;
                  y: number;
                  width: number;
                  height: number;
                };
              } | null;
            };
          }
        ).document;
        const el = doc.querySelector(s);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }, selector);

    const button = page.getByRole('button', { name: 'Install the app' });
    await expect(button).toHaveCount(0);
    await expect(page.locator('footer [data-install-slot]')).toHaveCount(1);
    const before = {
      slot: await box('footer [data-install-slot]'),
      footer: await box('footer'),
    };
    expect(before.slot).not.toBeNull();
    expect(before.footer).not.toBeNull();

    await fireInstallEvent(page, 'dismissed');
    await expect(button).toBeVisible();
    await expect(page.locator('footer [data-install-slot]')).toHaveCount(0);
    const after = { button: await box('footer button'), footer: await box('footer') };
    expect(after.button).not.toBeNull();
    expect(after.footer).not.toBeNull();
    // The button takes exactly the slot kept for it: same place and size, footer unmoved.
    expect(Math.abs(after.button!.x - before.slot!.x)).toBeLessThan(1);
    expect(Math.abs(after.button!.y - before.slot!.y)).toBeLessThan(1);
    expect(Math.abs(after.button!.width - before.slot!.width)).toBeLessThan(1);
    expect(Math.abs(after.button!.height - before.slot!.height)).toBeLessThan(1);
    expect(Math.abs(after.footer!.y - before.footer!.y)).toBeLessThan(1);
    expect(Math.abs(after.footer!.height - before.footer!.height)).toBeLessThan(1);

    // After the browser dialog is used the button goes, and the slot is kept for the visit.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button.click();
    await expect(button).toHaveCount(0);
    await expect(page.locator('footer [data-install-slot]')).toHaveCount(1);
    const afterUse = await box('footer');
    expect(afterUse!.y).toBe(after.footer!.y);
    expect(afterUse!.height).toBe(after.footer!.height);
  });

  test('the close X hides it for this visit; the sign-in page asks again after a reload', async ({
    page,
  }) => {
    await open(page, '/login');
    await fireInstallEvent(page, 'dismissed');
    const sheet = sheetOf(page);
    await sheet.getByRole('button', { name: 'Close' }).click({ timeout: SHOWS_WITHIN });
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(DELAY_MS + 1_000);
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await fireInstallEvent(page, 'dismissed');
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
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
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  // The check itself is never empty (it returned early when Google's button was not there, as on
  // the Docker stack, until 25 Dec 2026): a sign-in page without the marked slot fails it.
  test('the sign-in button check fails on a page that does not mark its sign-in slot', async ({
    page,
  }) => {
    await open(page, '/login');
    await withoutKeepClear(page);
    await page.evaluate((off) => {
      const marked = (globalThis as unknown as PageWindow).document.querySelectorAll(`[${off}]`);
      for (const element of Array.from(marked)) element.removeAttribute(off);
    }, KEEP_CLEAR_OFF);
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    await expect(expectSignInButtonFree(page, sheet)).rejects.toThrow(/marks its sign-in slot/);
  });

  // Sizes marked `layoutOnly`: the sign-in page keeps the card away by itself there (it would
  // cover the Google button), so its own layout is checked with the page's mark taken off.
  for (const [name, size, setup, maxHeight, layoutOnly] of [
    ['320 x 568', { width: 320, height: 568 }, null, MAX_HEIGHT.prompt, false],
    ['375 x 667', { width: 375, height: 667 }, null, MAX_HEIGHT.prompt, false],
    ['390 x 844', { width: 390, height: 844 }, null, MAX_HEIGHT.prompt, false],
    ['412 x 915', { width: 412, height: 915 }, null, MAX_HEIGHT.prompt, false],
    // Landscape: never taller than 40% of the screen.
    ['a landscape phone', { width: 844, height: 390 }, null, 390 * 0.4, true],
    ['a desktop', { width: 1280, height: 800 }, null, MAX_HEIGHT.prompt, false],
    ['130% text at 320px', { width: 320, height: 568 }, 'text130', 568 * 0.4, true],
    ['200% text', { width: 390, height: 844 }, 'zoom', 844, true],
    ['right-to-left', { width: 390, height: 844 }, 'rtl', MAX_HEIGHT.prompt, false],
  ] as const) {
    test(`small, at the bottom and usable at ${name}${layoutOnly ? ' (its own layout)' : ''}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await open(page, '/login');
      if (layoutOnly) await withoutKeepClear(page);
      if (setup) {
        await page.evaluate((change) => {
          const root = (globalThis as unknown as PageWindow).document.documentElement;
          if (change === 'zoom') root.style.fontSize = '200%';
          else if (change === 'text130') root.style.fontSize = '130%';
          else root.dir = 'rtl';
        }, setup);
      }
      await fireInstallEvent(page, 'accepted');
      const sheet = sheetOf(page);
      await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
      await waitForAnimations(page);
      await expectInsideViewport(page, sheet);
      await expectAtBottom(page, sheet);
      await expectHeightAtMost(sheet, maxHeight);
      const install = sheet.getByRole('button', { name: 'Install' });
      // Reachable: scrolled into view inside the card if the card is taller than the screen.
      await install.scrollIntoViewIfNeeded();
      await expect(install).toBeInViewport();
      await expect(sheet.getByRole('button', { name: 'Close' })).toBeInViewport();
      await shot(page, `android-login-${name.replace(/\W+/g, '-')}`);
      await expectSignInButtonFree(page, sheet);
      await expectFooterReachable(page, sheet);
    });
  }

  // Shown by itself on the sign-in page it now steps aside when the phone turns sideways (it would
  // cover the Google button: install-keep-clear.spec.ts); its own layout through the turns is
  // checked with the page's mark taken off, as on a page with nothing to keep clear.
  test('turning the phone while it shows: it stays at the bottom and the page keeps room (its own layout)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/login');
    await withoutKeepClear(page);
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    for (const size of [
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 412, height: 915 },
    ]) {
      await page.setViewportSize(size);
      await waitForAnimations(page);
      await expectInsideViewport(page, sheet);
      await expectAtBottom(page, sheet);
      await expectHeightAtMost(sheet, size.height * 0.4);
      // The room the page keeps: the card's height, its gap to the bottom and 12px above it.
      const box = (await sheet.boundingBox())!;
      const space = await page.evaluate(() => {
        const win = globalThis as unknown as PageWindow;
        return win
          .getComputedStyle(win.document.documentElement)
          .getPropertyValue('--install-card-space');
      });
      expect(Number.parseFloat(space)).toBeCloseTo(size.height - box.y + 12, -1);
    }
  });

  test('a much longer text (a translation, 130% text) wraps inside the card', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, '/login');
    // At 130% text on this phone the sign-in page keeps the card away by itself: its own layout.
    await withoutKeepClear(page);
    await page.evaluate(() => {
      (globalThis as unknown as PageWindow).document.documentElement.style.fontSize = '130%';
    });
    await fireInstallEvent(page, 'accepted');
    await expect(sheetOf(page)).toBeVisible({ timeout: SHOWS_WITHIN });
    // Renaming the title renames the dialog: hold on to it by its role and modality instead.
    const sheet = page.locator('[role="dialog"][aria-modal="false"]');
    await sheet.evaluate((card) => {
      const element = card as unknown as PageElement;
      element.querySelector('h2')!.textContent = 'Installieren Sie die Anwendungsoberfläche';
      element.querySelector('p')!.textContent =
        'Buchen Sie Plätze schneller direkt von Ihrem Startbildschirm aus, ohne Umwege.';
    });
    await waitForAnimations(page);
    await expectInsideViewport(page, sheet);
    await expectAtBottom(page, sheet);
    // A twice-as-long text with a 25-letter word, 130% text, the smallest phone: still well
    // under the whole screen (about 290px of 568).
    await expectHeightAtMost(sheet, 568 * 0.6);
    const card = (await sheet.boundingBox())!;
    for (const button of [
      sheet.getByRole('button', { name: 'Install' }),
      sheet.getByRole('button', { name: 'Close' }),
    ]) {
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
    }
    await shot(page, 'android-login-long-text-130');
  });

  test('shows on the student home above the bottom tabs, and steps aside for a booking', async ({
    page,
  }) => {
    test.skip(!MOCKS, 'Needs a signed-in student: the mock backend');
    await open(page, '/book', 'student_approved');
    await fireInstallEvent(page, 'accepted');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    await waitForAnimations(page);
    await shot(page, 'android-book');
    await expectAtBottom(page, sheet);
    await expectHeightAtMost(sheet, MAX_HEIGHT.prompt);
    await page
      // A free hour (#355 renamed the word Free to Avl).
      .getByRole('button', { name: /, Avl, .*book the whole court/ })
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
    await sheet.getByRole('button', { name: 'Close' }).click({ timeout: SHOWS_WITHIN });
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
    await expect(sheetOf(page)).toBeVisible({ timeout: SHOWS_WITHIN });
    await waitForAnimations(page);
    await expectInsideViewport(page, sheetOf(page));
    await expectAtBottom(page, sheetOf(page));
  });
});

test.describe('iPhone and iPad (no install API: one line of instructions)', () => {
  test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');

  test('the sign-in page shows one Add to Home Screen line at the bottom', async ({
    page,
  }, testInfo) => {
    await open(page, '/login');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    // One line with the icons, and the "···" hint: no numbered steps any more.
    await expect(sheet.getByRole('listitem')).toHaveCount(0);
    await expect(sheet.getByText('Tap Share, then Add to Home Screen.')).toBeVisible();
    await expect(sheet.getByText(/^No Share button\? Tap/)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Install' })).toHaveCount(0);
    await waitForAnimations(page);
    await expectInsideViewport(page, sheet);
    await expectAtBottom(page, sheet);
    await expectHeightAtMost(sheet, MAX_HEIGHT.steps);
    await expectAccessible(page);
    await shot(page, `iphone-login-${testInfo.project.name}`);
    await expectSignInButtonFree(page, sheet);
    await expectFooterReachable(page, sheet);
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
    // "Install the app" in the footer brings the line back at once.
    await page.getByRole('button', { name: 'Install the app' }).click();
    await expect(sheet).toBeVisible();
  });

  test('at 390 x 844 and 320 x 568 it stays under the size limit', async ({ page }) => {
    for (const size of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(size);
      await open(page, '/login');
      const sheet = sheetOf(page);
      await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
      await waitForAnimations(page);
      await expectInsideViewport(page, sheet);
      await expectAtBottom(page, sheet);
      await expectHeightAtMost(sheet, MAX_HEIGHT.steps);
      await shot(page, `iphone-login-${size.width}x${size.height}`);
      await expectSignInButtonFree(page, sheet);
    }
  });

  test('the student home shows it too, above the bottom tabs', async ({ page }) => {
    test.skip(!MOCKS, 'Needs a signed-in student: the mock backend');
    await open(page, '/book', 'student_approved');
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
    await waitForAnimations(page);
    await expectInsideViewport(page, sheet);
    await expectAtBottom(page, sheet);
    await expectHeightAtMost(sheet, MAX_HEIGHT.steps);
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
    await sheet.getByRole('button', { name: 'Close' }).click({ timeout: SHOWS_WITHIN });
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
    await expect(sheet).toBeVisible({ timeout: SHOWS_WITHIN });
  });
});
