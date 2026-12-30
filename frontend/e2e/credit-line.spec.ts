import { expect, test, type Page } from '@playwright/test';

/*
 * The credit line at the end of every page (SiteCredit): "Developed by the Centre for Learning
 * Futures", the last thing in <main>, under a hairline.
 *
 * From the owner's screenshots (30 Dec 2026):
 * - the whole phrase was the link, so the underline ran under "Developed by the" as well. Now only
 *   the name is the link;
 * - on a page shorter than the window (ID checks with nobody waiting) the line sat halfway down the
 *   page with empty space under it. Now the page grows to fill <main>, so the line keeps the bottom
 *   of the window; on a page longer than the window it still ends the content and scrolls with it.
 *
 * Runs with `pnpm e2e:mocks` (playwright.mocks.config.ts matches `credit-*` specs). Page scripts are
 * functions with the few browser members they use typed locally: the e2e project has no DOM types.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const CLEF = 'https://ahduni.edu.in/academics/schools-centres/centre-for-learning-futures/';
const CREDIT = '[data-site-credit]';
const NAME = 'Centre for Learning Futures';
const LINE = `Developed by the ${NAME}`;
/** Room a page may keep under the line: the shell's bottom padding (40 to 64px) and the tab bar. */
const UNDER = 160;

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}
interface PageElement {
  textContent: string | null;
  getBoundingClientRect: () => Rect;
}
interface PageDocument {
  documentElement: { scrollHeight: number; clientHeight: number };
  fonts: { ready: Promise<void> };
  querySelector: (selector: string) => PageElement | null;
}
interface PageWindow {
  innerHeight: number;
  scrollY: number;
  scrollTo: (x: number, y: number) => void;
  document: PageDocument;
}

/**
 * Open `path` with a mock persona. The sign-in page has no heading of its own: every other page
 * draws one, and nothing may still be loading under it.
 */
async function open(page: Page, persona: string, path: string): Promise<void> {
  await page.addInitScript((who) => {
    const win = globalThis as unknown as { localStorage: Storage };
    win.localStorage.setItem('au-mock-persona', who);
  }, persona);
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"], .animate-pulse')).toHaveCount(0);
  // The web font changes every height: measure only once it is in.
  await page.evaluate(() => (globalThis as unknown as PageWindow).document.fonts.ready);
}

/** Where the line is, in a window `vh` tall, on a page `docH` tall. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const credit = win.document.querySelector('[data-site-credit]')!;
    const box = credit.getBoundingClientRect();
    const tabs = win.document.querySelector('[data-bottom-tabs]');
    return {
      vh: win.innerHeight,
      docH: win.document.documentElement.scrollHeight,
      scrollY: win.scrollY,
      top: box.top,
      bottom: box.bottom,
      tabsTop: tabs ? tabs.getBoundingClientRect().top : null,
    };
  });
}

/** Scroll to the end of the page, where the line is, and measure it there. */
async function measureAtTheEnd(page: Page) {
  await page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    win.scrollTo(0, win.document.documentElement.scrollHeight);
  });
  return measure(page);
}

/** Pages of each shell, so a layout cannot lose the line without the other two hiding it. */
const PAGES = [
  { name: 'a staff page', persona: 'super_admin', path: '/admin/more' },
  { name: 'a student page', persona: 'student_approved', path: '/my-bookings' },
  { name: 'the not found page', persona: 'signed_out', path: '/no-such-page' },
];

test.describe('the credit line', () => {
  test.skip(!MOCKS, 'Needs the mock personas (pnpm e2e:mocks)');

  test('links only the name, with "Developed by the" as plain text', async ({ page }) => {
    for (const visit of PAGES) {
      await open(page, visit.persona, visit.path);
      const credit = page.locator(CREDIT);
      // One line of words, one space between the two parts.
      await expect(credit, visit.name).toHaveText(LINE);
      const link = credit.getByRole('link');
      await expect(link, visit.name).toHaveCount(1);
      // The underline covers the name only: the link's own text is the name, nothing more.
      await expect(link, visit.name).toHaveText(NAME);
      await expect(link, visit.name).toHaveAccessibleName(NAME);
      await expect(link, visit.name).toHaveAttribute('href', CLEF);
      await expect(link, visit.name).toHaveAttribute('target', '_blank');
    }
  });

  test('keeps the bottom of the window on a page shorter than it', async ({ page }) => {
    // A window taller than the content: the line goes to the bottom, not under the cards.
    for (const visit of [
      { name: 'a staff page in a 2000px window', persona: 'super_admin', path: '/admin/more', width: 1280, height: 2000 },
      { name: 'a student page in a 1600px window', persona: 'student_approved', path: '/profile', width: 390, height: 1600 },
      { name: 'the not found page', persona: 'signed_out', path: '/no-such-page', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: visit.width, height: visit.height });
      await open(page, visit.persona, visit.path);
      const box = await measure(page);
      // The window is taller than the content, so nothing scrolls and the page fills the window.
      expect(box.docH, visit.name).toBeLessThanOrEqual(box.vh + 2);
      expect(box.scrollY, visit.name).toBe(0);
      expect(box.top, visit.name).toBeLessThan(box.bottom);
      // At the bottom: inside the window, and no higher than the shell's padding allows.
      expect(box.bottom, visit.name).toBeLessThanOrEqual(box.vh);
      expect(box.bottom, visit.name).toBeGreaterThan(box.vh - UNDER);
    }
  });

  test('ends the content on a page longer than the window, and scrolls with it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Terms & regulations is a long document: the line belongs at its end, below the first screen.
    await open(page, 'student_approved', '/terms');
    const top = await measure(page);
    expect(top.docH).toBeGreaterThan(top.vh + 200);
    expect(top.top).toBeGreaterThan(top.vh);
    // Scrolled to the end, it is the last thing in the window.
    const end = await measureAtTheEnd(page);
    expect(end.bottom).toBeLessThanOrEqual(end.vh + 1);
    expect(end.bottom).toBeGreaterThan(end.vh - UNDER);
  });

  test('is never under the bottom tab bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Profile grows past the window with a booking or two: it scrolls, and the tabs stay put.
    await open(page, 'student_approved', '/profile');
    const end = await measureAtTheEnd(page);
    test.skip(end.tabsTop === null, 'No bottom tab bar on this page');
    expect(end.bottom).toBeLessThanOrEqual(end.tabsTop!);
  });
});
