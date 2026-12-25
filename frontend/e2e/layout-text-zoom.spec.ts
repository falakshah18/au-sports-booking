import { expect, test, type Page } from '@playwright/test';

/*
 * F-06 (cross-browser run, 25 Dec 2026; WCAG 1.4.4 and 1.4.10): with the text at 200% on a 393 px
 * iPhone, the bar on the sign-up and status pages (/terms, /pending, /onboarding/photos,
 * /rejected, /reverify) was wider than the screen: the Account menu ended at 408 px, so the page
 * scrolled sideways, and the logo and the menu stuck out of the 56 px bar over the page. Staff
 * booking a court (/book on a phone) had the same in their bar (432 px), and the staff bar's mark
 * stuck out below it.
 *
 * Text at 200% is the root font size at 200% (every size in the app is in rem), on a 393 px and
 * a 320 px wide phone. Checked: the page does not scroll sideways, and nothing in the app's own bar
 * (the layout's <header>, not a page's own heading block) reaches past the screen's edges or out
 * of the bar. Runs with `pnpm e2e:mocks` (mock personas); the scratch run used a config that also
 * matches `layout-*` specs (playwright.mocks.config.ts matches `install-*` and `history-*`).
 * Page scripts are functions with the few browser members they use typed locally: the e2e project
 * has no DOM types.
 */

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}
interface PageElement {
  tagName: string;
  className: unknown;
  textContent: string | null;
  closest: (selector: string) => PageElement | null;
  querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  getBoundingClientRect: () => Rect;
}
interface PageWindow {
  innerWidth: number;
  requestAnimationFrame: (callback: () => void) => number;
  document: {
    documentElement: { scrollWidth: number; style: { fontSize: string } };
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  };
}

interface Visit {
  persona: string;
  path: string;
  /** The page itself must not scroll sideways (its body is not this fix's: only the bar). */
  wholePage: boolean;
  /**
   * Widths where the page's own content is still too wide at 200% text, in a file outside the
   * layouts (reported with F-06): only the bar is checked there.
   */
  bodyTooWideAt?: number[];
}

const VISITS: Visit[] = [
  { persona: 'student_pending', path: '/pending', wholePage: true },
  // IdPhotoTile's caption row ("Back" and "Barcode side" side by side in a half-width tile).
  { persona: 'student_pending', path: '/onboarding/photos', wholePage: true, bodyTooWideAt: [320] },
  { persona: 'student_new', path: '/terms', wholePage: true },
  { persona: 'student_rejected', path: '/rejected', wholePage: true },
  { persona: 'student_expired', path: '/reverify', wholePage: true },
  { persona: 'signed_out', path: '/privacy', wholePage: true },
  // Staff booking a court: the student shell with the staff account bar.
  { persona: 'admin', path: '/book', wholePage: true },
  // The staff phone bar. The Sports office home's own cards are checked elsewhere.
  { persona: 'admin', path: '/admin', wholePage: false },
  { persona: 'super_admin', path: '/admin', wholePage: false },
];

const WIDTHS = [
  { width: 393, height: 852 },
  { width: 320, height: 568 },
];

async function open(page: Page, visit: Visit) {
  await page.addInitScript(
    (persona) =>
      (globalThis as unknown as { localStorage: Storage }).localStorage.setItem(
        'au-mock-persona',
        persona,
      ),
    visit.persona,
  );
  await page.goto(visit.path);
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
}

async function textAt200(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const win = globalThis as unknown as PageWindow;
        win.document.documentElement.style.fontSize = '200%';
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
      }),
  );
}

/** How the page and the layout's bar fit the screen now. */
function measure(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    const describe = (el: PageElement, r: Rect) =>
      `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 24)}" ` +
      `[${Math.round(r.left)}-${Math.round(r.right)} x ${Math.round(r.top)}-${Math.round(r.bottom)}]`;
    const bars = Array.from(doc.querySelectorAll('header')).filter((h) => !h.closest('main'));
    const offScreen: string[] = [];
    const outOfBar: string[] = [];
    let barsDrawn = 0;
    for (const bar of bars) {
      const box = bar.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      barsDrawn += 1;
      for (const el of Array.from(bar.querySelectorAll('*'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        // Screen-reader-only text is a 1px box clipped away on purpose.
        if (r.width <= 1 && r.height <= 1) continue;
        if (r.left < -0.5 || r.right > win.innerWidth + 0.5) offScreen.push(describe(el, r));
        if (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) outOfBar.push(describe(el, r));
      }
    }
    return {
      scrollWidth: doc.documentElement.scrollWidth,
      innerWidth: win.innerWidth,
      barsDrawn,
      offScreen: offScreen.slice(0, 4),
      outOfBar: outOfBar.slice(0, 4),
    };
  });
}

for (const size of WIDTHS) {
  for (const visit of VISITS) {
    test(`200% text, ${size.width} px: ${visit.path} as ${visit.persona} fits the screen`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await open(page, visit);
      await textAt200(page);
      const result = await measure(page);
      expect(result.offScreen, "parts of the app's bar past the screen's edge").toEqual([]);
      expect(result.outOfBar, "parts of the app's bar sticking out of it").toEqual([]);
      if (visit.wholePage && !visit.bodyTooWideAt?.includes(size.width)) {
        expect(result.scrollWidth, 'the page scrolls sideways').toBeLessThanOrEqual(
          result.innerWidth,
        );
      }
    });
  }
}

test('at normal text size the bars are as before: one row, 56 px tall', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 393, height: 852 });
  for (const visit of [VISITS[0], VISITS[6], VISITS[7]]) {
    await open(page, visit);
    const heights = await page.evaluate(() =>
      Array.from((globalThis as unknown as PageWindow).document.querySelectorAll('header'))
        .filter((h) => !h.closest('main'))
        .map((h) => h.getBoundingClientRect().height)
        .filter((height) => height > 0),
    );
    expect(heights.length, `${visit.path}: the app's bar`).toBeGreaterThan(0);
    // 56 px, and 57 with the student shell's 1px rule under its bar.
    for (const height of heights) {
      expect(Math.round(height), visit.path).toBeGreaterThanOrEqual(56);
      expect(Math.round(height), visit.path).toBeLessThanOrEqual(57);
    }
  }
});
