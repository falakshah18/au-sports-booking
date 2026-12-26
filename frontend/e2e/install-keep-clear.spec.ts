import { expect, test, type Page } from '@playwright/test';
import { waitForAnimations } from './helpers/a11y';

/*
 * LB-1 (live cross-browser run, 25 Dec 2026): on an iPhone 15 Pro held sideways (734 x 343) the
 * install card that shows by itself about 4 s after the sign-in page opens sat over "Continue with
 * Google" (card y 237-331, button y 262-306): a tap at the button landed on the card, and the
 * reader had to close it or scroll the page 76 px. The rule: the card never covers the sign-in
 * button, at any size. Where it would, it does not show by itself; "Install the app" still opens it
 * (the reader asked), and the card's other rules stay (never in the installed app, the close X and
 * Escape close it, it takes no focus by itself).
 *
 * "Never covers" is checked as the reader meets it: with the page as it opens, and at every scroll
 * position of the box that scrolls the sign-in page (8px steps), the card's box and the button's
 * box do not overlap, and a tap at the button's centre lands on the button. (The older check in
 * install-popup.spec.ts scrolled the button clear first, which the page's scroll padding always
 * does, so it could not see LB-1.) "The button" is the slot the page marks for it
 * (`data-install-card-keep-clear`, the box the card itself keeps clear), so the checks measure the
 * same thing whatever fills it, and a page without the mark fails them.
 *
 * Runs with `pnpm e2e:mocks` (the slot holds the mock button, "Continue with Google (mock)") and
 * `pnpm e2e` (the Docker stack, where Google's script is blocked: the slot holds "Try again", in the
 * same place; until FRONTEND-1, 25 Dec 2026, the checks looked for Google's own button there, found
 * none and checked nothing). Chromium stands in for Chrome on Android (a synthetic
 * `beforeinstallprompt`), WebKit for Safari on iOS (no install API: the steps card). Page scripts
 * are functions with the few browser members they use typed locally: the e2e project has no DOM
 * types.
 */
const DELAY_MS = 4000;
/**
 * How long a card that should show by itself may take: its 4 s delay, then its code, loaded only
 * then (InstallSheet's lazy panel). A busy machine took over 9 s (25 Dec 2026); a longer wait
 * costs nothing when the card shows on time.
 */
const SHOWS_WITHIN = DELAY_MS + 20_000;
const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;

/** A box as the page scripts below read it. */
interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}
interface PageElement {
  id: string;
  textContent: string | null;
  parentElement: PageElement | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  matches: (selector: string) => boolean;
  closest: (selector: string) => PageElement | null;
  getBoundingClientRect: () => Rect;
}
interface PageWindow {
  innerHeight: number;
  requestAnimationFrame: (callback: () => void) => number;
  Event: new (type: string, init: { cancelable: boolean }) => object;
  dispatchEvent: (event: unknown) => boolean;
  getComputedStyle: (element: unknown) => {
    overflowY: string;
    getPropertyValue: (name: string) => string;
  };
  document: {
    activeElement: PageElement | null;
    scrollingElement: PageElement | null;
    documentElement: { style: { fontSize: string } };
    querySelector: (selector: string) => PageElement | null;
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
    elementFromPoint: (x: number, y: number) => PageElement | null;
  };
}

interface Size {
  name: string;
  viewport: { width: number; height: number };
  /** The root font size (200% text: WCAG 1.4.4). */
  text?: string;
  /** It fits below the button here, so it must show by itself (the fix may not just hide it). */
  shows?: boolean;
  /**
   * It cannot fit below the button here on any stack (a phone on its side: the button ends lower
   * than the screen less the card; 200% text: a 366px card), so it must not show by itself.
   */
  stepsAside?: boolean;
}

const SIZES: Size[] = [
  { name: 'an iPhone 15 Pro on its side', viewport: { width: 734, height: 343 }, stepsAside: true },
  { name: 'a Pixel 7 on its side', viewport: { width: 851, height: 393 }, stepsAside: true },
  {
    name: "Playwright's Pixel 7 landscape",
    viewport: { width: 863, height: 360 },
    stepsAside: true,
  },
  { name: 'the 320px phone', viewport: { width: 320, height: 568 }, shows: true },
  { name: 'a phone', viewport: { width: 390, height: 844 }, shows: true },
  { name: 'a desktop', viewport: { width: 1280, height: 800 }, shows: true },
  { name: '200% text', viewport: { width: 390, height: 844 }, text: '200%', stepsAside: true },
  { name: '130% text on the 320px phone', viewport: { width: 320, height: 568 }, text: '130%' },
  { name: '200% text on a desktop', viewport: { width: 1280, height: 800 }, text: '200%' },
];

const cardOf = (page: Page) => page.getByRole('dialog', { name: 'Install the app' });

async function open(page: Page, text?: string) {
  // Mock persona for `pnpm dev:mocks` (ignored by the real stack).
  await page.addInitScript(`localStorage.setItem('au-mock-persona', 'signed_out')`);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  if (text) {
    await page.evaluate((size) => {
      (globalThis as unknown as PageWindow).document.documentElement.style.fontSize = size;
    }, text);
  }
}

/** Chrome, Edge and Samsung Internet offer installation with this event (counted, never shown). */
/**
 * Records, in the page, that the card has been put on the page and measured: as it mounts it
 * always sets `--install-card-space` on <html> (InstallSheetPanel), before it decides whether to
 * step aside, and removes it when it goes. Noted from the start, so a quick set-and-remove counts.
 */
const RECORD_CARD_MOUNT = `
  new MutationObserver((records) => {
    const has = (value) => (value || '').includes('--install-card-space');
    if (records.some((r) => has(r.oldValue) || has(r.target.getAttribute('style'))))
      window.__installCardMounted = true;
  }).observe(document, { attributes: true, attributeFilter: ['style'], attributeOldValue: true, subtree: true });
`;

/**
 * Call before `open`. The returned function resolves once the card that was due has been put on
 * the page (its code, loaded only then, has run) and the frame after: from then on it has either
 * shown or stepped aside, so "no card" means it stepped aside, not that a slow machine had not
 * loaded it yet.
 */
async function watchCardMount(page: Page) {
  await page.addInitScript(RECORD_CARD_MOUNT);
  return async () => {
    await page.waitForFunction(
      () => (globalThis as unknown as { __installCardMounted?: boolean }).__installCardMounted,
      undefined,
      { timeout: SHOWS_WITHIN },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const win = globalThis as unknown as PageWindow;
          win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
        }),
    );
  };
}

function fireInstallEvent(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const event = Object.assign(new win.Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
    });
    win.dispatchEvent(event);
  });
}

interface Coverage {
  /** What fills the marked slot (its button's text), or null: no marked slot drawn on the page. */
  action: string | null;
  /** How far the page's scroll box can scroll. */
  maxScroll: number;
  /** Scroll positions where the card's box overlaps the button's (the first few). */
  covered: { scrollTop: number; area: number }[];
  /** A tap at the button's centre, with the page as it is now, lands on the card. */
  tapLandsOnCard: boolean;
}

/** The card against the sign-in button, as it is now and at every scroll position. */
function coverage(page: Page): Promise<Coverage> {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    // The slot the page marks as its primary action: Google's button, the mock button, or "Try
    // again" where Google's script is blocked (the Docker stack). The box the card keeps clear.
    const action = doc.querySelector('[data-install-card-keep-clear]');
    if (!action || action.getBoundingClientRect().height === 0) {
      return { action: null, maxScroll: 0, covered: [], tapLandsOnCard: false };
    }
    const card = doc.querySelector('[data-install-card]');
    // The box that scrolls the sign-in page (a full-height box, not the window).
    let scroller = action.parentElement;
    while (
      scroller &&
      !(
        scroller.scrollHeight > scroller.clientHeight + 1 &&
        /auto|scroll/.test(win.getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    const box = scroller ?? doc.scrollingElement!;
    const overlap = (a: Rect, b: Rect) =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

    // A tap at the button's centre, with the page as it is now.
    const now = action.getBoundingClientRect();
    const onScreen = now.top >= 0 && now.bottom <= win.innerHeight;
    const hit = onScreen
      ? doc.elementFromPoint(now.left + now.width / 2, now.top + now.height / 2)
      : null;
    const tapLandsOnCard = Boolean(hit?.closest('[data-install-card]'));

    const start = box.scrollTop;
    const maxScroll = box.scrollHeight - box.clientHeight;
    const covered: { scrollTop: number; area: number }[] = [];
    for (let top = 0; ; top = Math.min(top + 8, maxScroll)) {
      box.scrollTop = top;
      const area = card ? overlap(action.getBoundingClientRect(), card.getBoundingClientRect()) : 0;
      if (area > 0) covered.push({ scrollTop: box.scrollTop, area: Math.round(area) });
      if (top >= maxScroll) break;
    }
    box.scrollTop = start;
    return {
      action: (action.textContent ?? '').trim().slice(0, 40) || 'Google button (iframe)',
      maxScroll,
      covered: covered.slice(0, 3),
      tapLandsOnCard,
    };
  });
}

async function expectNeverOverTheButton(page: Page) {
  const result = await coverage(page);
  // The slot is there whether Google's button loads or not: without it there is nothing the card
  // keeps clear, so the check itself would be empty.
  expect(result.action, 'the sign-in page marks its sign-in slot').not.toBeNull();
  expect(result.tapLandsOnCard, 'a tap at the sign-in button lands on the install card').toBe(
    false,
  );
  expect(result.covered, 'scroll positions where the card covers the sign-in button').toEqual([]);
}

test.beforeEach(async ({ context }) => {
  await context.route(GOOGLE, (route) => route.abort('blockedbyclient'));
});

for (const size of SIZES) {
  const label = `${size.viewport.width} x ${size.viewport.height}${size.text ? `, ${size.text}` : ''}`;
  test(`the card never covers the sign-in button: ${size.name} (${label})`, async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize(size.viewport);
    const cardMounted = await watchCardMount(page);
    await open(page, size.text);
    if (browserName === 'chromium') await fireInstallEvent(page);
    const card = cardOf(page);
    // Where it should not show, wait until it was due and was put on the page: a card that
    // wrongly shows is then on the screen, and the checks below catch it.
    const shown = size.shows
      ? await card.waitFor({ state: 'visible', timeout: SHOWS_WITHIN }).then(
          () => true,
          () => false,
        )
      : await cardMounted().then(() => card.isVisible());
    if (size.shows)
      expect(shown, 'it fits below the button here, so it shows by itself').toBe(true);
    if (size.stepsAside)
      expect(shown, 'it would cover the button here, so it does not show by itself').toBe(false);
    if (shown) await waitForAnimations(page);
    await expectNeverOverTheButton(page);
    if (!shown) return;
    // Its other rules: no focus by itself, and the close X closes it.
    const focusInCard = await page.evaluate(() =>
      Boolean(
        (globalThis as unknown as PageWindow).document.activeElement?.closest(
          '[data-install-card]',
        ),
      ),
    );
    expect(focusInCard).toBe(false);
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toBeHidden();
  });
}

// Trying to break it: the card's own size changes with no resize event (only its ResizeObserver
// sees it), and a reader who scrolls before the card is due.
test('text made larger while it shows by itself (200%): it steps aside rather than cover the button', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  if (browserName === 'chromium') await fireInstallEvent(page);
  const card = cardOf(page);
  await expect(card).toBeVisible({ timeout: SHOWS_WITHIN });
  await page.evaluate(() => {
    (globalThis as unknown as PageWindow).document.documentElement.style.fontSize = '200%';
  });
  await expect(card).toBeHidden();
  await expectNeverOverTheButton(page);
});

test('scrolled down before it is due on a short screen: it still does not show by itself', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 734, height: 343 });
  const cardMounted = await watchCardMount(page);
  await open(page);
  if (browserName === 'chromium') await fireInstallEvent(page);
  // Scrolled to the bottom, the button sits clear above where the card would be... until the
  // reader scrolls back up.
  await page.locator('main#main').evaluate((main) => {
    const scroller = (main as unknown as PageElement).parentElement!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await cardMounted();
  await expect(cardOf(page)).toBeHidden();
  await expectNeverOverTheButton(page);
});

test.describe('iPhone (no install API): "Install the app" still opens the card on a short screen', () => {
  test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');

  test('held sideways: not by itself, but asked for it opens with focus; Escape and the X close it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 734, height: 343 });
    const cardMounted = await watchCardMount(page);
    await open(page);
    const card = cardOf(page);
    await cardMounted();
    await expect(card).toBeHidden();
    const button = page.getByRole('button', { name: 'Install the app' });
    await button.click();
    await expect(card).toBeVisible();
    await expect(card).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    await button.click();
    await expect(card).toBeVisible();
    // Asked for, it may sit over the button: the page keeps room, so the button can still be
    // scrolled clear of it.
    const slot = page.locator('[data-install-card-keep-clear]');
    await slot.evaluate((element) =>
      (element as unknown as { scrollIntoView: (o: object) => void }).scrollIntoView({
        block: 'nearest',
      }),
    );
    await waitForAnimations(page);
    const a = (await slot.boundingBox())!;
    const c = (await card.boundingBox())!;
    expect(a.y + a.height).toBeLessThanOrEqual(c.y + 0.5);
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toBeHidden();
  });

  test('turning the phone while it shows by itself: it steps aside rather than cover the button', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    const card = cardOf(page);
    await expect(card).toBeVisible({ timeout: SHOWS_WITHIN });
    await page.setViewportSize({ width: 734, height: 343 });
    await expect(card).toBeHidden();
    await expectNeverOverTheButton(page);
    // The page no longer keeps room for it.
    const space = await page.evaluate(() => {
      const win = globalThis as unknown as PageWindow;
      return win
        .getComputedStyle(win.document.documentElement)
        .getPropertyValue('--install-card-space');
    });
    expect(space.trim()).toBe('');
  });
});

test.describe('Android (Chrome): turning the phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium stands in for Chrome');

  test('while it shows by itself: it steps aside rather than cover the button', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await fireInstallEvent(page);
    const card = cardOf(page);
    await expect(card).toBeVisible({ timeout: SHOWS_WITHIN });
    await page.setViewportSize({ width: 851, height: 393 });
    await expect(card).toBeHidden();
    await expectNeverOverTheButton(page);
    // Upright again: it stays away for this visit (no card popping in and out).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1_000);
    await expect(card).toBeHidden();
  });
});
