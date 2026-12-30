import { expect, test, type Page } from '@playwright/test';
import { waitForAnimations } from './helpers/a11y';

/*
 * F-05 (cross-browser run, 25 Dec 2026): on an iPhone 15 Pro and an iPhone SE (WebKit), with the
 * "Install the app" card up on the sign-in page, the footer (sports@ahduni.edu.in, "Sports at
 * Ahmedabad University", "Install the app", Privacy, Terms, the credit line) sat under the card and the page
 * was said not to scroll ("max scroll 0").
 *
 * The page does keep room under the card in WebKit: the sign-in page scrolls inside its own
 * full-height box, not the window, and that box ends in a spacer as tall as the card (LoginPage's
 * `data-install-card-spacer`). The report's probe read the window's scroll (always 0 here) and
 * scrolled the window. This spec scrolls the box a finger scrolls, to its end, and checks that
 * every link and button of the footer is clear of the card and that a tap at its centre reaches
 * it. Runs in WebKit (Safari on iOS has no install API: the steps card), with `pnpm e2e:mocks` and
 * `pnpm e2e`. Page scripts are functions with the few browser members they use typed locally: the
 * e2e project has no DOM types.
 */
const SHOWS_WITHIN = 24_000;
const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;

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
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: PageElement | null;
  contains: (other: PageElement | null) => boolean;
  querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  getBoundingClientRect: () => Rect;
}
interface PageWindow {
  innerHeight: number;
  getComputedStyle: (element: unknown) => { overflowY: string };
  document: {
    documentElement: { scrollHeight: number };
    querySelector: (selector: string) => PageElement | null;
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
    elementFromPoint: (x: number, y: number) => PageElement | null;
  };
}

const PHONES = [
  { name: 'an iPhone 15 Pro', viewport: { width: 393, height: 659 } },
  { name: 'an iPhone SE', viewport: { width: 375, height: 667 } },
  { name: 'an iPhone 16', viewport: { width: 390, height: 664 } },
];

test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');

test.beforeEach(async ({ context }) => {
  await context.route(GOOGLE, (route) => route.abort('blockedbyclient'));
});

async function openWithCard(page: Page) {
  // Mock persona for `pnpm dev:mocks` (ignored by the real stack).
  await page.addInitScript(`localStorage.setItem('au-mock-persona', 'signed_out')`);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  const card = page.getByRole('dialog', { name: 'Install the app' });
  await expect(card).toBeVisible({ timeout: SHOWS_WITHIN });
  await waitForAnimations(page);
  return card;
}

/** Scroll the box that scrolls the sign-in page to its end; report the footer against the card. */
function footerAtTheEnd(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    // The dev-only "Mock persona" pill (src/dev/PersonaSwitcher.tsx) floats above the install card
    // and so sits on the footer's last line here; it is not part of the page nor of a real build,
    // and it would be the element a tap lands on.
    for (const dev of Array.from(doc.querySelectorAll('[data-mock-persona-switcher]')))
      (dev as unknown as { style: { display: string } }).style.display = 'none';
    const footer = doc.querySelector('main footer')!;
    const card = doc.querySelector('[data-install-card]')!.getBoundingClientRect();
    let box = footer.parentElement;
    while (
      box &&
      !(
        box.scrollHeight > box.clientHeight + 1 &&
        /auto|scroll/.test(win.getComputedStyle(box).overflowY)
      )
    )
      box = box.parentElement;
    const room = box ? box.scrollHeight - box.clientHeight : 0;
    if (box) box.scrollTop = box.scrollHeight;
    const problems: string[] = [];
    let controls = 0;
    for (const control of Array.from(footer.querySelectorAll('a, button'))) {
      const r = control.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      controls += 1;
      const name = (control.textContent ?? '').trim().slice(0, 30);
      if (r.bottom > card.top) problems.push(`${name}: under the card (${Math.round(r.bottom)})`);
      const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(hit === control || control.contains(hit)))
        problems.push(`${name}: a tap at its centre misses it`);
    }
    return {
      scrolls: box !== null,
      room,
      cardHeight: Math.round(card.height),
      // The window itself never scrolls here: the reason the report saw "max scroll 0".
      windowScroll: doc.documentElement.scrollHeight - win.innerHeight,
      controls,
      problems,
    };
  });
}

for (const phone of PHONES) {
  test(`${phone.name} (${phone.viewport.width} x ${phone.viewport.height}): every footer link scrolls clear of the install card`, async ({
    page,
  }) => {
    await page.setViewportSize(phone.viewport);
    await openWithCard(page);
    const result = await footerAtTheEnd(page);
    expect(result.scrolls, 'the sign-in page has a box that scrolls').toBe(true);
    // At least as much room as the card takes (its height and the gaps around it).
    expect(result.room).toBeGreaterThanOrEqual(result.cardHeight);
    expect(result.controls).toBeGreaterThanOrEqual(5);
    expect(result.problems).toEqual([]);
  });
}

test('closed, the room goes: the page is one screen again where it fits', async ({ page }) => {
  await page.setViewportSize(PHONES[0].viewport);
  const card = await openWithCard(page);
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeHidden();
  const spacer = page.locator('[data-install-card-spacer]');
  await expect.poll(async () => (await spacer.boundingBox())?.height ?? 0).toBe(0);
});
