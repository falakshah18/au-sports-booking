import { expect, test, type Page } from '@playwright/test';

/*
 * The session ends while Book a court's confirm sheet is open, in real browsers (Chromium for
 * Android, WebKit for iPhone), against the mock backend (`pnpm e2e:mocks`).
 *
 * F-01 (cross-browser QA, 25 Dec 2026): in Chromium and Firefox the page went blank and stayed
 * blank on /book (WebKit was fine). The sheet's history entry made the page hold the Replace to
 * sign-in, the route guard swapped the page for its redirect, and as the page unmounted the
 * sheet's entry came off with a Back that undid that redirect. Expected: the "Your session has
 * ended" toast and /login?next=%2Fbook.
 *
 * F-07: Sign out in another tab now reaches this tab at once (BroadcastChannel), sheet open or not.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const ENDED = 'Your session has ended. Please sign in again.';

/** The browser members the page scripts below use (the e2e project has no DOM types). */
interface PageWindow {
  history: { state: Record<string, unknown> | null };
  localStorage: { setItem: (key: string, value: string) => void };
}

test.beforeEach(() => {
  test.skip(!MOCKS, 'Uses the mock backend: `pnpm e2e:mocks`');
});

async function openSheet(page: Page) {
  await page.addInitScript(`
    if (!sessionStorage.getItem('persona-set')) {
      localStorage.setItem('au-mock-persona', 'student_approved');
      sessionStorage.setItem('persona-set', '1');
    }
    sessionStorage.setItem('install-prompt-shown-this-session', '1');
  `);
  await page.goto('/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({
    timeout: 120_000,
  });
  await page.locator('[data-bottom-tabs]').getByRole('link', { name: 'Book', exact: true }).click();
  await expect(page.getByRole('table', { name: /courts and times/ })).toBeVisible();
  await page
    .getByRole('button', { name: /, Avl, Court \d, book the whole court$/ })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Book this court?' });
  await expect(sheet).toBeVisible();
  // The sheet holds a history entry of its own (Back closes it).
  await expect
    .poll(() =>
      page.evaluate(() => (globalThis as unknown as PageWindow).history.state?.__sheet ?? null),
    )
    .not.toBeNull();
  return sheet;
}

async function expectSignIn(page: Page) {
  await expect(page).toHaveURL(/\/login\?next=%2Fbook$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book a court on campus.');
  await expect(page.getByText(ENDED)).toBeVisible();
  // It stays: nothing brings back a blank /book.
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/login\?next=%2Fbook$/);
  await expect(page.locator('#main')).toBeVisible();
}

const endSession = (page: Page) =>
  page.evaluate(() =>
    (globalThis as unknown as PageWindow).localStorage.setItem('au-mock-persona', 'signed_out'),
  );

test('the session ends with the sheet open, then Book: the toast and the sign-in page', async ({
  page,
}) => {
  const sheet = await openSheet(page);
  await endSession(page);
  await sheet.getByRole('button', { name: /^Book / }).click();
  await expectSignIn(page);
});

test('the session ends with the sheet open, nobody taps: the next poll goes to sign-in', async ({
  page,
}) => {
  await openSheet(page);
  await endSession(page);
  // The board is polled every 15 s.
  await expectSignIn(page);
});

test('Sign out in another tab with the sheet open here: this tab goes to sign-in at once', async ({
  page,
  context,
}) => {
  await openSheet(page);
  const other = await context.newPage();
  await other.addInitScript(`sessionStorage.setItem('install-prompt-shown-this-session', '1');`);
  await other.goto('/profile');
  await expect(other.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({
    timeout: 60_000,
  });
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(/\/login$/);
  // Timed from the other tab's own arrival at sign-in: its sign-out request and the /login
  // page can take 12 s on a busy dev server, but the signal itself lands in under a second
  // (0.03 to 0.6 s measured, 25 Dec 2026), well before the board's next 15 s poll.
  const signedOutAt = Date.now();

  await expect(page).toHaveURL(/\/login\?next=%2Fbook$/, { timeout: 5_000 });
  expect(Date.now() - signedOutAt).toBeLessThan(5_000);
  await expectSignIn(page);
});
