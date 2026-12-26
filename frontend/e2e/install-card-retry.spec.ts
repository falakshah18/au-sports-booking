import { expect, test, type Page } from '@playwright/test';

/*
 * The install card's code is a file of its own, loaded only when the card is due (FRONTEND-15).
 * If it cannot load (offline before it was ever cached, or a deploy that no longer has the file),
 * the card shown by itself is left out for the page's life. QA 25 Dec 2026: "Install the app" in
 * the sign-in footer then did nothing at all. Now each tap tries to load the file once more: the
 * card opens if it loads, and a short message says so if it still cannot.
 *
 * In a real browser, because a failed load must not stay failed: a browser could keep a failed
 * module for the page's life (Chrome and WebKit ask for it again, 25 Dec 2026). WebKit stands in
 * for Safari on iOS (no install API: the footer asks for the card with the steps). The file
 * (`/src/features/install/InstallSheetPanel.tsx` on the dev server) is refused with a network
 * error, as an offline browser sees it, by a handler in the app's own mock worker: Playwright's
 * routes do not see what a service worker answers. So it runs with `pnpm e2e:mocks` only (in a
 * build, a failed lazy file online also reloads the page once: pwa/reloadOnStaleChunk.ts).
 */
test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');
test.skip(process.env.E2E_MOCKS !== '1', 'Refuses the file in the mock worker: `pnpm e2e:mocks`');

const DELAY_MS = 4000;
const GOOGLE = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleapis\.com|gstatic\.com)\//;

const cardOf = (page: Page) => page.getByRole('dialog', { name: 'Install the app' });
const footerButton = (page: Page) => page.getByRole('button', { name: 'Install the app' });
const failedMessage = (page: Page) => page.getByText(/^Couldn.t load the install steps\./);

/** What the page script below keeps in the page (the e2e project has no DOM types). */
interface GateWindow {
  __cardFile?: { offline: boolean; requests: number };
}

interface Gate {
  /** Refuse the card's file (as an offline browser would), or let it through. */
  setOffline: (offline: boolean) => Promise<void>;
  /** How often the card's file was asked for (a browser that kept a failed load asks no more). */
  requests: () => Promise<number>;
}

/** A handler in the app's own mock worker that refuses the card's file while offline. */
async function cardFileGate(page: Page): Promise<Gate> {
  await page.addScriptTag({
    type: 'module',
    content: `
      // The app's own copies, as the page loaded them: the dev server adds a query (msw's version;
      // ?t=... to a file edited since it started), and another URL would be another copy (a
      // worker that was never started).
      const loaded = (path) => performance.getEntriesByType('resource').map((e) => e.name)
        .find((name) => name.split('?')[0].endsWith(path));
      const { worker } = await import(loaded('/src/mocks/browser.ts'));
      const { http, HttpResponse } = await import(loaded('/node_modules/.vite/deps/msw.js'));
      window.__cardFile = { offline: true, requests: 0 };
      worker.use(
        // MSW matches the path without the query (the dev server may add ?t=...).
        http.get('*/src/features/install/InstallSheetPanel.tsx', () => {
          window.__cardFile.requests += 1;
          return window.__cardFile.offline ? HttpResponse.error() : undefined;
        }),
      );
      window.__cardFileReady = true;
    `,
  });
  await page.waitForFunction(
    () => (globalThis as { __cardFileReady?: boolean }).__cardFileReady,
    undefined,
    { timeout: 20_000 },
  );
  return {
    setOffline: (offline) =>
      page.evaluate((value) => {
        (globalThis as unknown as GateWindow).__cardFile!.offline = value;
      }, offline),
    requests: () =>
      page.evaluate(() => (globalThis as unknown as GateWindow).__cardFile?.requests ?? 0),
  };
}

/** The sign-in page, where the card's file fails to load as the card comes due by itself. */
async function openWithFailedCard(page: Page) {
  await page.context().route(GOOGLE, (route) => route.abort('blockedbyclient'));
  await page.addInitScript(`localStorage.setItem('au-mock-persona', 'signed_out')`);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  // Into the app's worker once the page has started it, well before the card is due (4 s).
  const gate = await cardFileGate(page);
  // Due by itself after its delay: its file is asked for, and refused.
  await expect.poll(() => gate.requests(), { timeout: DELAY_MS + 20_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(cardOf(page)).toBeHidden();
  // The page carries on: never the app's error page.
  await expect(page.getByText(/Unexpected Application Error/i)).toHaveCount(0);
  return gate;
}

test('back online, "Install the app" loads the card it could not load before', async ({ page }) => {
  const gate = await openWithFailedCard(page);
  const before = await gate.requests();
  await gate.setOffline(false);
  await footerButton(page).click();
  await expect(cardOf(page)).toBeVisible({ timeout: 20_000 });
  expect(await gate.requests(), 'the file was asked for again').toBeGreaterThan(before);
  await expect(failedMessage(page)).toHaveCount(0);
  // The card works as ever: asked for, it takes focus; Close closes it.
  await expect(cardOf(page)).toBeFocused();
  await cardOf(page).getByRole('button', { name: 'Close' }).click();
  await expect(cardOf(page)).toBeHidden();
});

test('still offline: a short message says so, once however often it is tapped', async ({
  page,
}) => {
  const gate = await openWithFailedCard(page);
  const before = await gate.requests();
  await footerButton(page).click();
  await expect(failedMessage(page)).toBeVisible({ timeout: 20_000 });
  await expect(failedMessage(page)).toHaveText(
    "Couldn't load the install steps. Check your connection and try again.",
  );
  await expect(cardOf(page)).toBeHidden();
  expect(await gate.requests(), 'the tap tried again').toBeGreaterThan(before);
  await footerButton(page).click();
  await page.waitForTimeout(1_000);
  await expect(failedMessage(page)).toHaveCount(1);
  // And once back online, the next tap opens it.
  await gate.setOffline(false);
  await footerButton(page).click();
  await expect(cardOf(page)).toBeVisible({ timeout: 20_000 });
  await expect(failedMessage(page)).toHaveCount(0);
});
