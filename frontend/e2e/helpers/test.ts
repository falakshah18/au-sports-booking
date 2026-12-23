import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
} from '@playwright/test';
import { istDay, msToNextIstHour } from '../clock';

/** The server's clock as the test sees it (global-setup.ts measured the stack's offset). */
export function serverNow(): Date {
  return new Date(Date.now() + Number(process.env.E2E_CLOCK_OFFSET_MS ?? 0));
}

/** The server's IST calendar day `daysAhead` from now, YYYY-MM-DD. */
export function serverDay(daysAhead = 0): string {
  return istDay(serverNow(), daysAhead);
}

/**
 * Specs that look at the slot happening now (Today's "now" cell, a booking seeded in the
 * `current` slot) must not cross the hour, when that slot ends: wait for the next one when less
 * than `headroomMs` is left. At most `headroomMs` plus a few seconds; call it from `beforeAll`.
 */
export async function waitForSlotHeadroom(headroomMs = 5 * 60_000): Promise<void> {
  const left = msToNextIstHour(serverNow());
  if (left >= headroomMs) return;
  base.setTimeout(left + 60_000);
  await new Promise((resolve) => setTimeout(resolve, left + 5_000));
}

// Google is never needed (sign-in uses AUTH_TEST_MODE): any request to it fails the page loudly.
export const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;

/**
 * The install popup kept out of the way (src/features/install): the visitor already has the app
 * (installMemory.ts), and a real `beforeinstallprompt` from Chromium never reaches the app.
 */
const NO_INSTALL_POPUP =
  "try { localStorage.setItem('install-app-installed', '1'); } catch (e) {}" +
  "addEventListener('beforeinstallprompt', function (e) { e.stopImmediatePropagation(); }, true);";

/** Puts a context on the server's clock (time keeps flowing) and cuts it off from Google. */
export async function prepareContext(context: BrowserContext): Promise<void> {
  await context.clock.install({ time: serverNow() });
  await context.route(GOOGLE, (route) => route.abort('blockedbyclient'));
  // The install popup appears on /login, /book and /admin a few seconds in (WebKit's iPhone gets
  // the steps; Chromium may fire beforeinstallprompt): every spec here plays a visitor who already
  // has the app. install-popup.spec.ts tests the popup itself.
  await context.addInitScript(NO_INSTALL_POPUP);
}

/** Another person's browser (own cookies), in IST and on the server's clock. */
export async function newContext(
  browser: Browser,
  options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    viewport: { width: 1366, height: 768 },
    ...options,
  });
  await prepareContext(context);
  return context;
}

/** Playwright's `test`, with every default context prepared the same way. */
export const test = base.extend({
  // `provide` is Playwright's fixture callback (not named `use`, which the React hooks lint reads).
  context: async ({ context }, provide) => {
    await prepareContext(context);
    await provide(context);
  },
});

export { expect };
