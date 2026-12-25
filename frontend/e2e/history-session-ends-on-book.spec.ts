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
 *
 * QA 25 Dec 2026, round 2: the cross-tab test passed with the signal broken. The mock sign-out
 * also signs this tab out (the mock persona is shared), so the board's own poll (every 15 s) got a
 * 401 and made the same redirect, toast and URL, and the 5 s budget was counted from the other tab
 * reaching sign-in, which can take 12 s on a busy dev server. Now every 401 answer this tab gets
 * from the API is recorded with the page it was on: one on /book before the redirect means a poll
 * moved the tab, not the signal, and the test fails.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const ENDED = 'Your session has ended. Please sign in again.';

/** The browser members the page scripts below use (the e2e project has no DOM types). */
interface PageWindow {
  history: { state: Record<string, unknown> | null };
  localStorage: { setItem: (key: string, value: string) => void };
}

/** A 401 answer from the API, with the page the tab was on when it came. */
interface Api401 {
  url: string;
  path: string;
  at: number;
}

/**
 * Records every 401 the page's API requests get, whoever answers them (the mock service worker
 * here: Playwright's own response events do not see what a service worker answers in every
 * engine). The app calls the global `fetch` for each request, so a wrapper installed before any
 * page script sees them all.
 */
async function record401s(page: Page): Promise<Api401[]> {
  const seen: Api401[] = [];
  await page.exposeBinding('__e2eApi401', (_source, answer: Api401) => {
    seen.push(answer);
  });
  await page.addInitScript(`
    (() => {
      const send = window.__e2eApi401;
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await original(input, init);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (response.status === 401 && url.includes('/api/')) {
          void send({ url, path: location.pathname, at: Date.now() });
        }
        return response;
      };
    })();
  `);
  return seen;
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
  // The first slots answer can take a while on a busy machine (WebKit sat on "Loading times" for
  // 20 s once, 25 Dec 2026): the times are only the way in, not what is checked.
  await expect(page.getByRole('table', { name: /courts and times/ })).toBeVisible({
    timeout: 60_000,
  });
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
  const api401s = await record401s(page);
  await openSheet(page);
  const other = await context.newPage();
  await other.addInitScript(`sessionStorage.setItem('install-prompt-shown-this-session', '1');`);
  await other.goto('/profile');
  await expect(other.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({
    timeout: 60_000,
  });
  // Nothing has signed this tab out yet.
  expect(api401s, '401 answers before Sign out').toEqual([]);
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(/\/login$/);
  // Counted from the other tab's arrival at sign-in (its sign-out request and the /login page can
  // take 12 s on a busy dev server); the signal itself lands in under a second (0.03 to 0.6 s
  // measured, 25 Dec 2026). The wait is longer than one board poll (15 s) on purpose: if the
  // signal is lost, the poll's 401 moves this tab, and the check below catches it.
  const signedOutAt = Date.now();
  await expect(page).toHaveURL(/\/login\?next=%2Fbook$/, { timeout: 20_000 });
  const movedAfter = Date.now() - signedOutAt;

  // The proof that the signal moved this tab: no request of its own was refused while it was
  // still on Book a court (a poll's 401 makes the very same redirect, toast and URL).
  expect(
    api401s.filter((answer) => answer.path === '/book'),
    '401 answers on /book before the redirect (a poll moved the tab, not the signal)',
  ).toEqual([]);
  expect(movedAfter, 'ms from the other tab reaching sign-in to this tab moving').toBeLessThan(
    5_000,
  );
  await expectSignIn(page);
});
