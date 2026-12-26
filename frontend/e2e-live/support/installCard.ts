import { expect, type Page } from '@playwright/test';

/**
 * The "Install the app" card on the sign-in page (frontend/src/features/install), as the live
 * suite sees it. It shows by itself about 4 s after the page opens, at the bottom of the screen:
 * on iPhones and iPads (Safari has no install API: one line of steps) and in Chrome, Edge and
 * Samsung Internet once the browser offers installation (`beforeinstallprompt`). Desktop Firefox
 * and Safari have no install API and get no card (platform.ts).
 *
 * Rules checked here (LB-1, live cross-browser run 25 Dec 2026): it never covers the Google button
 * (where it would, on a phone held sideways or with large text, it does not show by itself, and
 * "Install the app" still opens it), it takes no focus by itself, and the close X and Escape close
 * it.
 */

/** How long a page is open before the card shows by itself (INSTALL_SHEET_DELAY_MS). */
export const INSTALL_CARD_DELAY_MS = 4000;

export const installCard = (page: Page) => page.getByRole('dialog', { name: 'Install the app' });

/**
 * Where the card comes from on this project: by itself (iPhone, iPad), after Chrome's install
 * offer (Chromium: a fresh Playwright context never gets one, so the suite fires a synthetic
 * `beforeinstallprompt`, whose prompt() does nothing), or not at all (desktop Firefox, Safari).
 */
export type CardSource = 'by-itself' | 'install-offer' | 'none';

export function cardSource(browserName: string, isMobile: boolean | undefined): CardSource {
  if (browserName === 'webkit') return isMobile ? 'by-itself' : 'none';
  if (browserName === 'chromium') return 'install-offer';
  return 'none';
}

/** Offers installation the way Chrome does: a `beforeinstallprompt` whose prompt() does nothing. */
export async function offerInstall(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
    });
    window.dispatchEvent(event);
  });
}

/**
 * Extra time, after its delay, for the card's code: loaded only once the card is due (a lazy
 * chunk), so a slow load can bring it well after the 4 s.
 */
export const CARD_CODE_SLACK_MS = 20_000;

/**
 * Records, in the page, that the card has been put on the page and measured: as it mounts it
 * always sets `--install-card-space` on <html> (InstallSheetPanel), before it decides whether to
 * step aside, and removes it when it goes. Noted from the start, so a quick set-and-remove
 * counts. support/live.ts adds it to every live context.
 */
export const RECORD_CARD_MOUNT = `
new MutationObserver((records) => {
  const has = (value) => (value || '').includes('--install-card-space');
  if (records.some((r) => has(r.oldValue) || has(r.target.getAttribute('style'))))
    window.__installCardMounted = true;
}).observe(document, { attributes: true, attributeFilter: ['style'], attributeOldValue: true, subtree: true });`;

/**
 * Waits for the card to show by itself; false if it was put on the page and stepped aside (it
 * would cover the sign-in button), or has not come at all by its delay plus `slackMs`. Returns as
 * soon as either is known, so a card that steps aside costs no long wait.
 */
export async function cardAppears(
  page: Page,
  delayMs = INSTALL_CARD_DELAY_MS,
  slackMs = CARD_CODE_SLACK_MS,
): Promise<boolean> {
  const card = installCard(page);
  const timeout = delayMs + slackMs;
  const mounted = page.waitForFunction(
    () => (window as { __installCardMounted?: boolean }).__installCardMounted === true,
    undefined,
    { timeout },
  );
  const known = await Promise.any([mounted, card.waitFor({ state: 'visible', timeout })]).then(
    () => true,
    () => false,
  );
  if (!known) return false;
  // A card that steps aside goes in the same frame it came; two frames on, it is either up or gone.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return card.isVisible();
}

/**
 * T2 (live run, 25 Dec 2026): on iPhone 15 Pro, "Privacy" in the sign-in footer was tapped 5.3 s
 * after the page opened, just as the card slid up over the footer, and the tap hit the card. On
 * projects where the card shows by itself, wait for it and close it with its X before tapping the
 * footer; elsewhere there is nothing to wait for. Where it does not show by itself (a phone held
 * sideways: it would cover the Google button) it steps aside as it comes, and that ends the wait.
 * A slow load that brings the card late is waited for (`CARD_CODE_SLACK_MS`), so it cannot slide
 * over the footer after the check.
 */
export async function closeInstallCardIfItShows(
  page: Page,
  project: { browserName: string; isMobile?: boolean },
  delayMs = INSTALL_CARD_DELAY_MS,
  slackMs = CARD_CODE_SLACK_MS,
): Promise<'closed' | 'none'> {
  if (cardSource(project.browserName, project.isMobile) !== 'by-itself') return 'none';
  if (!(await cardAppears(page, delayMs, slackMs))) return 'none';
  const card = installCard(page);
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeHidden();
  return 'closed';
}

export interface CardCoverage {
  /** The sign-in action found: Google's iframe, or the app's loading or error text (null: none). */
  action: string | null;
  /** How far the box that scrolls the page can scroll. */
  maxScroll: number;
  /** Scroll positions (8px steps) where the card's box overlaps the action's (the first few). */
  covered: { scrollTop: number; area: number }[];
  /** A tap at the action's centre, with the page as it is now, lands on the card. */
  tapLandsOnCard: boolean;
  /** The action can be scrolled so it ends above the card (the page keeps room for it). */
  reachable: boolean;
}

/**
 * The card against the sign-in button (LB-1), with the page as it is now and at every scroll
 * position of the box that scrolls the sign-in page (a full-height box, not the window). The
 * page's scroll position is put back afterwards.
 */
export function cardCoverage(page: Page): Promise<CardCoverage> {
  return page.evaluate(() => {
    const action =
      document.querySelector('iframe[src*="accounts.google.com/gsi/button"]') ??
      [...document.querySelectorAll('main p, main [role="alert"], main button')].find((el) =>
        /Loading Google sign-in|Sign-in isn.t available|Continue with Google/.test(
          el.textContent ?? '',
        ),
      ) ??
      null;
    if (!action || action.getBoundingClientRect().height === 0) {
      return { action: null, maxScroll: 0, covered: [], tapLandsOnCard: false, reachable: true };
    }
    const card = document.querySelector('[data-install-card]');
    let scroller = action.parentElement;
    while (
      scroller &&
      !(
        scroller.scrollHeight > scroller.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    const box = scroller ?? document.scrollingElement ?? document.documentElement;
    const overlap = (a: DOMRect, b: DOMRect) =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

    const now = action.getBoundingClientRect();
    const onScreen = now.top >= 0 && now.bottom <= window.innerHeight;
    const hit = onScreen
      ? document.elementFromPoint(now.left + now.width / 2, now.top + now.height / 2)
      : null;
    const tapLandsOnCard = Boolean(hit?.closest('[data-install-card]'));

    const start = box.scrollTop;
    const maxScroll = box.scrollHeight - box.clientHeight;
    const covered: { scrollTop: number; area: number }[] = [];
    let reachable = !card;
    for (let top = 0; ; top = Math.min(top + 8, maxScroll)) {
      box.scrollTop = top;
      const a = action.getBoundingClientRect();
      if (card) {
        const c = card.getBoundingClientRect();
        const area = overlap(a, c);
        if (area > 0) covered.push({ scrollTop: box.scrollTop, area: Math.round(area) });
        if (a.top >= 0 && (a.bottom <= c.top || a.right <= c.left || a.left >= c.right))
          reachable = true;
      }
      if (top >= maxScroll) break;
    }
    box.scrollTop = start;
    const label =
      action.tagName === 'IFRAME'
        ? 'google-iframe'
        : (action.textContent ?? '').trim().slice(0, 40);
    return { action: label, maxScroll, covered: covered.slice(0, 3), tapLandsOnCard, reachable };
  });
}

/** Is focus inside the card? (Shown by itself it must take none.) */
export function focusInsideCard(page: Page): Promise<boolean> {
  return page.evaluate(() => Boolean(document.activeElement?.closest('[data-install-card]')));
}
