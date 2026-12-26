import { expect, test, type Page } from '@playwright/test';

/*
 * The staff pages at 200% text, round 2 of the 25 Dec 2026 QA, in WebKit and Chromium against the
 * mock backend (`pnpm e2e:mocks`; playwright.mocks.config.ts matches `layout-*` specs). Text at
 * 200% is the root font size at 200% (every size in the app is in rem), as layout-text-zoom.
 *
 * - f-7, f-8: the staff phone bar cut the page title to one letter and "…" on a 393 px phone (the
 *   home link, the gaps and the role tag left about 70 px). Now the title wraps, on a row of its
 *   own when less than 8rem is left; at normal text the bar is one 56 px row as before.
 * - f-7: the bar grows with the text, but History's sticky column names (md to lg) still stuck
 *   56 px from the top, under the bar. They now stick under its real height.
 * - f-4: the "Right now" tiles one under another sat border on border. They now have a gap
 *   between them, and each tile's own rows stay as tight as before (a subgrid).
 *
 * Round 3 (26 Dec 2026):
 * - keyboard focus moved back up History's list landed under the sticky column names (the page
 *   kept 1rem under the bar, the names are 2.5rem tall), from md and at lg;
 * - at lg the bar's height was taken as 56 px, but the desktop bars are 4rem: with larger text a
 *   focused field went under the AU Red bar;
 * - a Super admin's bar took three rows at 200% text on a 360 to 374 px phone (the role tag did not
 *   fit beside the mark, so it went on a row of its own and the title on a third);
 * - the New block wizard's bar stayed 56 px at 200% text: "New block" spilled over the top of the
 *   screen and over the progress bar.
 * Page scripts are functions with the few browser members they use typed locally: the e2e project
 * has no DOM types.
 */
const MOCKS = process.env.E2E_MOCKS === '1';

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
  tagName: string;
  focus: (options?: { preventScroll?: boolean }) => void;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: PageElement | null;
  closest: (selector: string) => PageElement | null;
  contains: (other: PageElement | null) => boolean;
  querySelector: (selector: string) => PageElement | null;
  querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  getBoundingClientRect: () => Rect;
}
interface PageWindow {
  innerWidth: number;
  innerHeight: number;
  scrollTo: (x: number, y: number) => void;
  requestAnimationFrame: (callback: () => void) => number;
  getComputedStyle: (element: unknown) => { fontSize: string; scrollPaddingTop: string };
  document: {
    documentElement: PageElement & { style: { fontSize: string } };
    querySelector: (selector: string) => PageElement | null;
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
    elementFromPoint: (x: number, y: number) => PageElement | null;
    activeElement: PageElement | null;
  };
}

async function open(page: Page, persona: string, path: string) {
  await page.addInitScript((who) => {
    const win = globalThis as unknown as {
      localStorage: Storage;
      sessionStorage: Storage;
    };
    win.localStorage.setItem('au-mock-persona', who);
    // The install card (once per session after sign-in) is not what is checked here.
    win.sessionStorage.setItem('install-prompt-shown-this-session', '1');
  }, persona);
  await page.goto(path);
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('main .animate-pulse')).toHaveCount(0, { timeout: 60_000 });
}

async function textAt(page: Page, percent: number) {
  await page.evaluate(
    (value) =>
      new Promise<void>((resolve) => {
        const win = globalThis as unknown as PageWindow;
        win.document.documentElement.style.fontSize = `${value}%`;
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
      }),
    percent,
  );
}

/** The staff phone bar: its box, its title's box and whether the title is cut, in px and rem. */
function phoneBar(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    const rem = parseFloat(win.getComputedStyle(doc.documentElement).fontSize);
    const bar = Array.from(doc.querySelectorAll('header')).find(
      (h) => h.getBoundingClientRect().height > 0 && !h.closest('main'),
    )!;
    const row = bar.querySelector('div')!;
    const title = row.querySelector('p')!;
    const link = row.querySelector('a')!;
    const tag = row.querySelector(':scope > span');
    const b = bar.getBoundingClientRect();
    const t = title.getBoundingClientRect();
    const l = link.getBoundingClientRect();
    return {
      rem,
      bar: b,
      title: t,
      link: l,
      tag: tag ? tag.getBoundingClientRect() : null,
      text: (title.textContent ?? '').trim(),
      cut: title.scrollWidth > title.clientWidth + 1,
      published: doc.documentElement.style.fontSize,
      appbarVar: (
        doc.documentElement as unknown as {
          style: { getPropertyValue: (n: string) => string };
        }
      ).style.getPropertyValue('--staff-appbar-height'),
      scrollPaddingTop: parseFloat(win.getComputedStyle(doc.documentElement).scrollPaddingTop),
    };
  });
}

const TITLED_PAGES = [
  { persona: 'super_admin', path: '/admin/rules', title: 'Rules & regulations' },
  { persona: 'admin', path: '/admin/history', title: 'History & export' },
];

test.describe('the staff phone bar', () => {
  for (const visit of TITLED_PAGES) {
    test(`200% text: "${visit.title}" can be read in full, on a row of its own`, async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      await open(page, visit.persona, visit.path);
      await textAt(page, 200);
      const bar = await phoneBar(page);
      expect(bar.text).toBe(visit.title);
      expect(bar.cut, 'the title is cut off').toBe(false);
      // At least 8rem wide (here: the whole row), and under the mark, not beside it.
      expect(bar.title.width / bar.rem).toBeGreaterThanOrEqual(8);
      expect(bar.title.top).toBeGreaterThanOrEqual(bar.link.bottom - 1);
      // The role tag stays on the first row, beside the mark.
      expect(bar.tag, 'the role tag').not.toBeNull();
      expect(bar.tag!.bottom).toBeLessThanOrEqual(bar.link.bottom + 1);
      // Inside the bar and the screen.
      expect(bar.title.bottom).toBeLessThanOrEqual(bar.bar.bottom + 0.5);
      expect(bar.title.right).toBeLessThanOrEqual(bar.bar.right + 0.5);
      // The bar's height, published for what sticks under it and the page's scroll padding.
      expect(parseFloat(bar.appbarVar)).toBeCloseTo(bar.bar.height, 0);
      // (1rem more: WebKit counts that rem at the browser's 16 px on the root element.)
      expect(bar.scrollPaddingTop).toBeGreaterThanOrEqual(bar.bar.height + 16 - 0.5);
      expect(bar.scrollPaddingTop).toBeLessThanOrEqual(bar.bar.height + bar.rem + 0.5);
    });

    test(`normal text: "${visit.title}" sits beside the mark in one 56 px row, as before`, async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      await open(page, visit.persona, visit.path);
      const bar = await phoneBar(page);
      expect(bar.cut).toBe(false);
      expect(Math.round(bar.bar.height)).toBe(56);
      // One row: the title's middle on the mark's middle, the role tag after the title.
      const middle = (r: Rect) => (r.top + r.bottom) / 2;
      expect(Math.abs(middle(bar.title) - middle(bar.link))).toBeLessThan(2);
      expect(bar.title.left).toBeGreaterThan(bar.link.right);
      expect(bar.tag!.left).toBeGreaterThanOrEqual(bar.title.right);
      expect(parseFloat(bar.appbarVar)).toBeCloseTo(56, 0);
    });
  }
});

test.describe("History's sticky column names, tablet widths (md to lg)", () => {
  test.use({ viewport: { width: 900, height: 1000 } });

  for (const percent of [100, 200]) {
    test(`stay under the staff phone bar at ${percent}% text`, async ({ page }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      await open(page, 'admin', '/admin/history');
      await expect(page.getByRole('table', { name: /^Bookings / }).first()).toBeVisible();
      await textAt(page, percent);
      const result = await page.evaluate(() => {
        const win = globalThis as unknown as PageWindow;
        const doc = win.document;
        const table = doc.querySelector('main table')!;
        // Scrolled so the table's top has gone under the bar: the names stick.
        const top = table.getBoundingClientRect().top;
        win.scrollTo(0, top + 400);
        const bar = Array.from(doc.querySelectorAll('header')).find(
          (h) => h.getBoundingClientRect().height > 0 && !h.closest('main'),
        )!;
        const th = table.querySelector('thead th')!;
        const b = bar.getBoundingClientRect();
        const r = th.getBoundingClientRect();
        // The top of the names' row, 2 px in: the row itself, not the bar over it.
        const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + 2);
        return {
          barBottom: b.bottom,
          barHeight: b.height,
          thTop: r.top,
          seen: hit !== null && (hit === th || th.contains(hit)),
        };
      });
      expect(result.barHeight).toBeGreaterThanOrEqual(percent === 200 ? 80 : 55);
      expect(Math.abs(result.thTop - result.barBottom), 'gap or overlap, px').toBeLessThan(1);
      expect(result.seen, 'the column names are not under the bar').toBe(true);
    });
  }
});

/** The "Right now" tiles: their boxes, and the label, number and subtitle boxes in each. */
function tiles(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    const heading = Array.from(doc.querySelectorAll('main h2')).find(
      (h) => (h.textContent ?? '').trim() === 'Right now',
    )!;
    const list = heading.parentElement!.querySelector('ul')!;
    return Array.from(list.querySelectorAll(':scope > li')).map((li) => {
      const [label, number, subtitle] = Array.from(li.querySelectorAll(':scope > p')).map((p) =>
        p.getBoundingClientRect(),
      );
      return { box: li.getBoundingClientRect(), label, number, subtitle };
    });
  });
}

const TILE_LAYOUTS = [
  { name: 'one column (200% text, a phone)', percent: 200, width: 0, columns: 1 },
  { name: 'two columns (a phone)', percent: 100, width: 0, columns: 2 },
  { name: 'four columns (a tablet)', percent: 100, width: 820, columns: 4 },
];

test.describe('"Right now" tiles', () => {
  for (const layout of TILE_LAYOUTS) {
    test(`${layout.name}: a gap between tiles, and each tile's rows as tight as before`, async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      if (layout.width) await page.setViewportSize({ width: layout.width, height: 1000 });
      await open(page, 'admin', '/admin');
      await textAt(page, layout.percent);
      const all = await tiles(page);
      expect(all).toHaveLength(4);
      // Rows of tiles, by their top.
      const rows: (typeof all)[] = [];
      for (const tile of all) {
        const row = rows.find((r) => Math.abs(r[0].box.top - tile.box.top) < 1);
        if (row) row.push(tile);
        else rows.push([tile]);
      }
      expect(rows.map((r) => r.length)).toEqual(
        Array.from({ length: 4 / layout.columns }, () => layout.columns),
      );
      const rem = layout.percent === 200 ? 32 : 16;
      // Between rows of tiles: the gap beside them (12 px, 16 px from md), never border on border.
      for (let i = 1; i < rows.length; i += 1) {
        const gap = rows[i][0].box.top - Math.max(...rows[i - 1].map((t) => t.box.bottom));
        expect(gap, `gap above row ${i + 1}, px`).toBeGreaterThanOrEqual(0.75 * rem - 0.5);
        expect(gap).toBeLessThanOrEqual(1 * rem + 0.5);
      }
      for (const row of rows) {
        // Side by side: the numbers share a line (the subgrid), whatever the labels' lengths.
        const numberTops = row.map((t) => t.number.top);
        expect(Math.max(...numberTops) - Math.min(...numberTops)).toBeLessThan(1);
        const labelsEnd = Math.max(...row.map((t) => t.label.bottom));
        for (const t of row) {
          // Inside a tile no row gap: the number 0.5rem under the labels' row (its mt-2), the
          // subtitle 0.375rem under the number (mt-1.5).
          expect(t.number.top - labelsEnd, 'label to number, px').toBeCloseTo(0.5 * rem, 0);
          expect(t.subtitle.top - t.number.bottom, 'number to subtitle, px').toBeCloseTo(
            0.375 * rem,
            0,
          );
        }
      }
    });
  }
});

/*
 * Round 3: where keyboard focus lands when it moves back up to something above the screen. The
 * browser scrolls it to the page's scroll padding: that must clear the app bar and, on History, the
 * sticky column names under it.
 */

/**
 * Puts a focusable half under what covers the top of the page (the app bar, or History's stuck
 * column names), focuses the next one without scrolling and presses Shift+Tab: focus goes back to
 * the half-hidden one and the browser scrolls it into view, to the page's scroll padding. (A
 * control wholly off screen is centred by Chromium; one partly on screen goes to the padding's
 * edge, as in Firefox and Safari whichever it is.)
 */
async function focusBackUp(page: Page, selector: string) {
  const placed = await page.evaluate((selector) => {
    const win = globalThis as unknown as PageWindow & {
      scrollY: number;
      scrollBy: (x: number, y: number) => void;
    };
    const doc = win.document;
    const all = Array.from(doc.querySelectorAll(selector)).filter(
      (el) => el.getBoundingClientRect().height > 0,
    );
    // One about two thirds down the list, so there is page above and below it.
    const index = Math.max(1, Math.floor((all.length * 2) / 3));
    const target = all[index - 1];
    const from = all[index];
    if (!target || !from) return false;
    // First near the top, so whatever sticks is stuck; then half under it.
    win.scrollTo(0, win.scrollY + target.getBoundingClientRect().top - 300);
    const bar = Array.from(doc.querySelectorAll('header')).find(
      (h) => h.getBoundingClientRect().height > 0 && !h.closest('main'),
    )!;
    const th = doc.querySelector('main thead th');
    const cover = Math.max(
      bar.getBoundingClientRect().bottom,
      th ? th.getBoundingClientRect().bottom : 0,
    );
    const box = target.getBoundingClientRect();
    win.scrollBy(0, box.top - (cover - box.height / 2));
    from.focus({ preventScroll: true });
    return doc.activeElement === from;
  }, selector);
  expect(placed, 'focus placed below the target').toBe(true);
  await page.keyboard.press('Shift+Tab');
  // The browser scrolls the newly focused element into view.
  await page.waitForTimeout(200);
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    const focused = doc.activeElement!;
    // The fixed or sticky bar at the top that is drawn now (the phone one or the desktop one).
    const bar = Array.from(doc.querySelectorAll('header')).find(
      (h) => h.getBoundingClientRect().height > 0 && !h.closest('main'),
    )!;
    const th = doc.querySelector('main thead th');
    return {
      tag: focused.tagName,
      focused: focused.getBoundingClientRect(),
      barBottom: bar.getBoundingClientRect().bottom,
      headBottom: th ? th.getBoundingClientRect().bottom : null,
      innerHeight: win.innerHeight,
    };
  });
}

const HISTORY_FOCUS = [
  { name: 'a tablet (md), normal text', viewport: { width: 900, height: 1000 }, percent: 100 },
  { name: 'a tablet (md), 200% text', viewport: { width: 900, height: 1000 }, percent: 200 },
  { name: 'a desktop (lg), normal text', viewport: { width: 1280, height: 800 }, percent: 100 },
  // lg is 64rem: 1536 px at 150% text.
  { name: 'a desktop (lg), 150% text', viewport: { width: 1600, height: 900 }, percent: 150 },
];

test.describe('History: keyboard focus never lands under the bar or the sticky column names', () => {
  for (const visit of HISTORY_FOCUS) {
    test(visit.name, async ({ page }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      await page.setViewportSize(visit.viewport);
      await open(page, 'admin', '/admin/history');
      await expect(page.getByRole('table', { name: /^Bookings / }).first()).toBeVisible();
      await textAt(page, visit.percent);
      const at = await focusBackUp(page, 'main table tbody button');
      expect(at.tag).toBe('BUTTON');
      expect(at.headBottom, 'the column names stick').not.toBeNull();
      expect(at.headBottom!, 'under the bar').toBeGreaterThanOrEqual(at.barBottom - 1);
      expect(at.focused.top, 'the focused name is below the column names').toBeGreaterThanOrEqual(
        at.headBottom! - 0.5,
      );
      expect(at.focused.bottom).toBeLessThanOrEqual(at.innerHeight);
    });
  }
});

test.describe('a desktop (lg) at 150% text: keyboard focus never lands under the 4rem bar', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test("Booking rules' fields", async ({ page }) => {
    test.skip(!MOCKS, 'Needs a mock staff persona');
    await open(page, 'super_admin', '/admin/settings');
    await textAt(page, 150);
    const selector = 'main input:not([type="hidden"]), main textarea, main select, main button';
    const at = await focusBackUp(page, selector);
    expect(at.headBottom).toBeNull();
    // The desktop bar is 4rem (96 px here), not 56 px.
    expect(at.barBottom).toBeGreaterThanOrEqual(95.5);
    expect(at.focused.top, 'the focused field is below the bar').toBeGreaterThanOrEqual(
      at.barBottom - 0.5,
    );
  });
});

test.describe("200% text on a 360 to 374 px phone: a Super admin's bar is two rows", () => {
  for (const width of [360, 374]) {
    test(`${width} px`, async ({ page }) => {
      test.skip(!MOCKS, 'Needs a mock staff persona');
      await page.setViewportSize({ width, height: 780 });
      await open(page, 'super_admin', '/admin/rules');
      await textAt(page, 200);
      const bar = await phoneBar(page);
      expect(bar.cut, 'the title is cut off').toBe(false);
      // Row 1: the mark (and the role tag when it fits beside it); row 2: the title.
      expect(bar.title.top, 'the title under the mark').toBeGreaterThanOrEqual(bar.link.bottom - 1);
      if (bar.tag && bar.tag.height > 0) {
        expect(bar.tag.bottom, 'the role tag on the first row').toBeLessThanOrEqual(
          bar.link.bottom + 1,
        );
      }
      // Nothing else: the bar ends with the title's row (and its 0.5rem padding).
      expect(bar.bar.bottom - bar.title.bottom, 'under the title, px').toBeLessThanOrEqual(
        0.5 * bar.rem + 1,
      );
    });
  }
});

test.describe("the New block wizard's bar at 200% text (a phone)", () => {
  test('grows with the title, inside the screen and above the progress bar', async ({ page }) => {
    test.skip(!MOCKS, 'Needs a mock staff persona');
    await open(page, 'admin', '/admin/blocks');
    await textAt(page, 200);
    await page.getByRole('button', { name: 'New block' }).click();
    const wizard = page.getByRole('dialog', { name: 'New block' });
    await expect(wizard).toBeVisible();
    const result = await page.evaluate(() => {
      const doc = (globalThis as unknown as PageWindow).document;
      const dialog = doc.querySelector('[role="dialog"][aria-label="New block"]')!;
      const header = dialog.querySelector('header')!;
      const row = header.querySelector('div')!;
      const title = Array.from(row.querySelectorAll('p')).find(
        (p) => (p.textContent ?? '').trim() === 'New block',
      )!;
      const back = row.querySelector('button')!;
      const progress = header.querySelector('[role="progressbar"]');
      return {
        row: row.getBoundingClientRect(),
        title: title.getBoundingClientRect(),
        back: back.getBoundingClientRect(),
        progressTop: progress ? progress.getBoundingClientRect().top : null,
      };
    });
    expect(result.title.top, 'the title starts on the screen').toBeGreaterThanOrEqual(0);
    expect(result.back.top, 'the back button starts on the screen').toBeGreaterThanOrEqual(0);
    for (const [name, box] of [
      ['the title', result.title],
      ['the back button', result.back],
    ] as const) {
      expect(box.top, `${name} inside the bar`).toBeGreaterThanOrEqual(result.row.top - 0.5);
      expect(box.bottom, `${name} inside the bar`).toBeLessThanOrEqual(result.row.bottom + 0.5);
    }
    expect(result.progressTop, 'the progress bar').not.toBeNull();
    expect(result.title.bottom, 'the title above the progress bar').toBeLessThanOrEqual(
      result.progressTop! + 0.5,
    );
  });
});
