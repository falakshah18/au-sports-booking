import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people } from './helpers/fixtures';
import { expect, test } from './helpers/test';

/*
 * The browser's own time and date fields on Block courts and Booking rules (QA 25 Dec 2026):
 *
 * - F-06: with 200% text on a 393 px phone, Booking rules' "Courts are open from … to …" row was
 *   535 px wide and the page scrolled sideways (WCAG 1.4.4, 1.4.10). iPhone Safari draws a time
 *   field about 410 px wide at that size, and "to" with its field could not shrink. Seen in WebKit
 *   only: run it there too, against the mock backend (see below).
 * - F-10: Chromium showed no focus ring on the last part of a time field (AM/PM): the field had
 *   the ring on its hours and minutes only. Every part now shows the same ring as other controls.
 *
 * Runs on the Docker stack (`pnpm e2e`, signed in as the fixture Super admin), or against the mock
 * backend with E2E_MOCKS=1 (the mock Super admin persona), for example in WebKit at 393 px.
 */
const MOCKS = process.env.E2E_MOCKS === '1';

/** The browser members the page scripts below read (the e2e project has no DOM types). */
interface PageWindow {
  innerWidth: number;
  document: {
    documentElement: { scrollWidth: number; style: { fontSize: string } };
    activeElement: { tagName: string; getAttribute(name: string): string | null } | null;
  };
  getComputedStyle(element: unknown): { outlineStyle: string; outlineWidth: string };
}

async function openAsSuperAdmin(page: Page, path: string): Promise<void> {
  if (MOCKS) {
    // Set on a page of the app, then opened: an init script's persona did not reach WebKit's app.
    await page.goto('/privacy');
    await page.evaluate(() => {
      localStorage.setItem('au-mock-persona', 'super_admin');
    });
    await page.goto(path);
  } else {
    await signInAs(page, people.superAdmin, path);
  }
}

/** The page is wider than the screen (it scrolls sideways). */
function sideways(page: Page) {
  return page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    return { width: w.document.documentElement.scrollWidth, screen: w.innerWidth };
  });
}

/** What has focus, and whether it shows a ring. */
function focusRing(page: Page) {
  return page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    const active = w.document.activeElement;
    if (!active) return null;
    const style = w.getComputedStyle(active);
    return {
      tag: active.tagName,
      type: active.getAttribute('type'),
      label: active.getAttribute('aria-label') ?? active.getAttribute('id'),
      ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2,
    };
  });
}

/**
 * Focus `field`, then Tab `tabs` times: what had focus at each stop. In Chromium and Firefox each
 * part of a time or date field (hours, minutes, AM/PM; day, month, year) is a stop of its own.
 */
async function focusStops(page: Page, field: ReturnType<Page['getByLabel']>, tabs: number) {
  await field.focus();
  const stops = [await focusRing(page)];
  for (let n = 0; n < tabs; n += 1) {
    await page.keyboard.press('Tab');
    stops.push(await focusRing(page));
  }
  return stops.filter((stop) => stop?.type === 'time' || stop?.type === 'date');
}

test.describe('the browser’s own time and date fields', () => {
  test('Booking rules at 200% text on a 393 px phone: nothing scrolls sideways (F-06)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await openAsSuperAdmin(page, '/admin/settings');
    await expect(page.getByRole('heading', { name: 'Booking rules', level: 1 })).toBeVisible({
      timeout: 120_000,
    });
    await expect(page.getByLabel('Courts close at', { exact: true })).toBeVisible();
    // 200% text: every size in the app is in rem, so the root font size is the text size.
    await page.evaluate(() => {
      (globalThis as unknown as PageWindow).document.documentElement.style.fontSize = '200%';
    });
    await expect(page.locator('html')).toHaveCSS('font-size', '32px');
    await expect(page.getByLabel('Courts close at', { exact: true })).toHaveCSS(
      'font-size',
      /^(3[0-9]|[4-9][0-9])(\.\d+)?px$/,
    );
    const { width, screen } = await sideways(page);
    expect(width).toBeLessThanOrEqual(screen);
    // The closing time is still in view, whole, beside its "to".
    const box = (await page.getByLabel('Courts close at', { exact: true }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(screen);
  });

  test('Block courts and Booking rules: every part of a time or date field shows the focus ring (F-10)', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Keyboard focus: a desktop check');
    await page.setViewportSize({ width: 1366, height: 900 });
    await openAsSuperAdmin(page, '/admin/settings');
    await expect(page.getByRole('heading', { name: 'Booking rules', level: 1 })).toBeVisible({
      timeout: 120_000,
    });
    // Hours, minutes and AM/PM of "Courts are open from", then of "Courts close at".
    const rules = await focusStops(
      page,
      page.getByLabel('Courts are open from', { exact: true }),
      5,
    );
    expect(rules.length).toBeGreaterThanOrEqual(2);
    expect(rules.filter((stop) => !stop?.ring)).toEqual([]);

    await page.goto('/admin/blocks');
    const panel = page.getByRole('region', { name: 'New block' });
    await expect(panel.getByLabel('Starts')).toBeVisible({ timeout: 60_000 });
    // Starts and Ends (hours, minutes, AM/PM), then First day (day, month, year).
    const blocks = await focusStops(page, panel.getByLabel('Starts'), 8);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks.filter((stop) => !stop?.ring)).toEqual([]);
  });

  // Activity log's From and To were missed when each page added its own ring (QA 25 Dec 2026):
  // one rule in index.css now covers every date and time field in the app.
  test('Activity log: every part of the From and To dates shows the focus ring (F-10)', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Keyboard focus: a desktop check');
    await page.setViewportSize({ width: 1366, height: 900 });
    await openAsSuperAdmin(page, '/admin/audit');
    await expect(page.getByRole('heading', { name: 'Activity log', level: 1 })).toBeVisible({
      timeout: 120_000,
    });
    const dates = page.getByRole('group', { name: 'Dates' });
    // From (day, month, year and, in Chrome, its calendar button: the part that had no ring),
    // then To.
    const stops = await focusStops(page, dates.getByLabel('From'), 5);
    expect(new Set(stops.map((stop) => stop?.label)).size, 'From and To were both reached').toBe(2);
    expect(stops.filter((stop) => !stop?.ring)).toEqual([]);
  });
});
