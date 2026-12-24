import { expect, test, type Page } from '@playwright/test';

/*
 * Book a court and the browser's Back button, in real browsers (Chromium for Android, WebKit for
 * iPhone), against the mock backend (`pnpm e2e:mocks`): it books courts in the mock database.
 *
 * Review of #354, round 3:
 * - student-r2-2: the Book tab on "You're in!" did nothing visible and left a second /book entry,
 *   so after Done the first Back went /book → /book and did nothing.
 * - student-r2-6: a reload (pull to refresh, the "Reload" toast, a restored tab) on "You're in!"
 *   with the Invite sheet open left two such entries: the first two Backs did nothing. The page
 *   now steps back off them as it starts. Measured here too: no second page load.
 *
 * Round 4 (student-r3-1, student-r3-4, shared-r3-2): Forward onto the entry of a sheet that had
 * closed (by Back, or Done) left every link on the page doing nothing, and the next Back opened
 * the last link tapped. The page now steps back off such an entry, and links work.
 */
const MOCKS = process.env.E2E_MOCKS === '1';

/** The browser members the page scripts below use (the e2e project has no DOM types). */
interface PageWindow {
  history: { state: Record<string, unknown> | null; forward: () => void };
  location: { pathname: string };
  sessionStorage: { getItem: (key: string) => string | null };
}

async function openBookFromProfile(page: Page) {
  await page.addInitScript(`
    localStorage.setItem('au-mock-persona', 'student_approved');
    sessionStorage.setItem('install-prompt-shown-this-session', '1');
    sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1));
  `);
  await page.goto('/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({
    timeout: 120_000,
  });
  await page.locator('[data-bottom-tabs]').getByRole('link', { name: 'Book', exact: true }).click();
  await expect(page.getByRole('table', { name: /courts and times/ })).toBeVisible();
}

async function bookACourt(page: Page) {
  await page
    .getByRole('button', { name: /, Free, Court \d, book the whole court$/ })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Book this court?' });
  await sheet.getByRole('button', { name: /^Book / }).click();
  await expect(page.getByRole('heading', { name: "You're in!" })).toBeVisible();
}

const mark = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as PageWindow).history.state?.__sheet ?? null);
const loads = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as PageWindow).sessionStorage.getItem('loads'));

test.beforeEach(() => {
  test.skip(!MOCKS, 'Books courts in the mock backend: `pnpm e2e:mocks`');
});

test('the Book tab on "You\'re in!" shows the board, and one Back leaves Book a court', async ({
  page,
}) => {
  await openBookFromProfile(page);
  await bookACourt(page);
  await page.locator('[data-bottom-tabs]').getByRole('link', { name: 'Book', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "You're in!" })).toHaveCount(0);
  await expect.poll(() => mark(page)).toBeNull();

  await page.goBack();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
});

test('a reload on "You\'re in!" with the Invite sheet open: one Back leaves Book a court', async ({
  page,
}) => {
  await openBookFromProfile(page);
  await bookACourt(page);
  await page.getByRole('button', { name: 'Invite friends' }).click();
  await expect(page.getByRole('dialog', { name: 'Invite friends' })).toBeVisible();
  expect(await mark(page)).not.toBeNull();

  await page.reload();
  await expect(page.getByRole('table', { name: /courts and times/ })).toBeVisible();
  await expect.poll(() => mark(page)).toBeNull();
  // Stepping back off the old entries is not another page load.
  expect(await loads(page)).toBe('2');

  await page.goBack();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
});

/** The browser's Forward button (same page: Playwright's goForward waits for a page load). */
async function pressForward(page: Page) {
  await page.evaluate(() => (globalThis as unknown as PageWindow).history.forward());
  await page.waitForTimeout(300);
}

async function myBookingsThenBackTwice(page: Page) {
  await page
    .locator('[data-bottom-tabs]')
    .getByRole('link', { name: 'My bookings', exact: true })
    .click();
  await expect(page).toHaveURL(/\/my-bookings$/);
  await expect(page.getByRole('heading', { level: 1, name: 'My bookings' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/book$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/profile$/);
}

test('the sheet closed with Back, then Forward, then a tab: the tab opens, and Back works', async ({
  page,
}) => {
  await openBookFromProfile(page);
  await page
    .getByRole('button', { name: /, Free, Court \d, book the whole court$/ })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'Book this court?' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Book this court?' })).toHaveCount(0);
  await expect.poll(() => mark(page)).toBeNull();

  await pressForward(page);
  await expect.poll(() => mark(page)).toBeNull();
  await expect(page).toHaveURL(/\/book$/);
  await myBookingsThenBackTwice(page);
});

test('Done on "You\'re in!", then Forward, then a tab: the tab opens, and Back works', async ({
  page,
}) => {
  await openBookFromProfile(page);
  await bookACourt(page);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => mark(page)).toBeNull();

  await pressForward(page);
  await expect.poll(() => mark(page)).toBeNull();
  await myBookingsThenBackTwice(page);
});
