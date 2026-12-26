import { expect, test, type Browser, type Page } from '@playwright/test';

/*
 * F-10 (cross-browser run, 25 Dec 2026): on a desktop the toast "A new version of the app is ready
 * / Reload" sat over the sign-in footer's Privacy link; it stays until it is answered, so the link
 * could not be reached without dismissing it. The rule, the same as for the install card: while a
 * toast shows, the page keeps room at its bottom as tall as the toasts, so every link can be
 * scrolled (or, on the desktop sign-in page, is already) clear of them.
 *
 * Any toast takes the same room. In the mock app the one that lands on the sign-in page is "Your
 * session has ended": signed in on Book a court, the session ends (the app's own event), and the
 * app goes to the sign-in page with that toast; hovering it keeps it up while the page is checked.
 * Runs with `pnpm e2e:mocks` (it needs a mock persona; playwright.mocks.config.ts matches
 * `layout-*` specs). Page scripts are functions with the few browser members they use typed
 * locally: the e2e project has no DOM types.
 *
 * Round 2 of the QA (25 Dec 2026):
 * - f-1: an iPad held sideways (1180 x 820, a touch screen at the desktop layout) kept no room:
 *   the footer's touch padding overrode it, so the toast sat over Terms and Privacy.
 * - f-5: on the desktop sign-in page the room grew the footer and the centred column moved, so the
 *   Google button jumped about 32 px as a toast came or went. It must stay put.
 * - f-2: the room was measured from the toasts' top once, and the stack moving without changing
 *   size (bottom tabs or a decision bar mounting) went unnoticed: signed in from /login with a toast
 *   up, Book a court's last row could not be scrolled above it (64 px short), nor a staff page's
 *   when an ID check's decision bar appeared under an error toast (77 px short).
 *
 * Round 3 (26 Dec 2026), the desktop sign-in page again:
 * - classic scrollbars (Chrome and Edge on Windows) take room. On a short window the toast's room
 *   made the column scroll, its scrollbar came and took 15 px of the column's width, and Google's
 *   button, drawn to that width, was drawn again as the toast came and again as it went;
 * - a column scrolled while a toast was up was pulled back when the toast went, so the button
 *   jumped under the pointer (42 px at 1024 x 640, more with two toasts);
 * - at 1024 x 600 with "Install the app" showing the column scrolled (16 px): #360 promised that
 *   window fits without scrolling.
 * Playwright's headless Chromium hides scrollbars (--hide-scrollbars) and phone emulation draws
 * overlay ones, so the scrollbar checks launch a desktop Chrome of their own without that switch.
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
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  clientWidth: number;
  offsetWidth: number;
  parentElement: PageElement | null;
  closest: (selector: string) => PageElement | null;
  contains: (other: PageElement | null) => boolean;
  querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  getBoundingClientRect: () => Rect;
}
interface PageWindow {
  innerHeight: number;
  localStorage: { setItem: (key: string, value: string) => void };
  dispatchEvent: (event: unknown) => boolean;
  Event: new (type: string) => object;
  getComputedStyle: (element: unknown) => { overflowY: string };
  document: {
    scrollingElement: PageElement | null;
    querySelector: (selector: string) => PageElement | null;
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
    elementFromPoint: (x: number, y: number) => PageElement | null;
  };
}

const SESSION_ENDED = 'Your session has ended. Please sign in again.';

/** Signed in on Book a court, then the session ends: the sign-in page with the toast up. */
async function signInPageWithToast(page: Page) {
  // A pointer over a toast keeps it up (ToastProvider pauses its countdown): each toast gets one
  // the moment it is added, in the page, so its 5 s cannot run out before the page is checked.
  // (Its 5 s run from the session's end, and on a busy machine the sign-in page can take longer
  // than that to arrive: a hover from here came too late in WebKit, 25 Dec 2026.)
  await page.addInitScript(`
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.parentElement?.matches('[aria-live]')) {
            node.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  `);
  await page.addInitScript(() =>
    (globalThis as unknown as PageWindow).localStorage.setItem(
      'au-mock-persona',
      'student_approved',
    ),
  );
  await page.goto('/book');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    // Signed out from now on (the mock /me answers 401), then the app's own "session ended" event.
    win.localStorage.setItem('au-mock-persona', 'signed_out');
    win.dispatchEvent(new win.Event('au:session-expired'));
  });
  await expect(page).toHaveURL(/\/login/);
  const toast = page.getByText(SESSION_ENDED);
  await expect(toast).toBeVisible();
  await expect(page.locator('main h1').first()).toBeVisible();
  // Still up a while later: the countdown is paused.
  await page.waitForTimeout(500);
  await expect(toast).toBeVisible();
  return toast;
}

/**
 * Every link and button of the sign-in page's footer, with each box that scrolls the page scrolled
 * to its end: the ones that the toasts' stack covers, or that a tap at the centre does not reach.
 */
function coveredFooterControls(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as PageWindow;
    const doc = win.document;
    const footer = doc.querySelector('main footer');
    if (!footer) return { footer: false, covered: [] as string[] };
    // The dev server's "Mock persona" button (never in a production build) floats at the right
    // edge: out of the way, so only the app's own layers are measured.
    for (const button of Array.from(doc.querySelectorAll('button'))) {
      if (!/Mock persona/.test(button.textContent ?? '')) continue;
      const layer = button.closest('.fixed') as unknown as { style: { display: string } } | null;
      if (layer) layer.style.display = 'none';
    }
    // Scroll every box around the footer that scrolls (the page's box on phones, the column on a
    // desktop) to its end, and the window too.
    for (let box = footer.parentElement; box; box = box.parentElement) {
      if (
        box.scrollHeight > box.clientHeight + 1 &&
        /auto|scroll/.test(win.getComputedStyle(box).overflowY)
      )
        box.scrollTop = box.scrollHeight;
    }
    const root = doc.scrollingElement;
    if (root) root.scrollTop = root.scrollHeight;
    // The toasts: the cards in the fixed stack around the live regions.
    const toasts = Array.from(doc.querySelectorAll('[aria-live] > div')).map((t) =>
      t.getBoundingClientRect(),
    );
    const covered: string[] = [];
    for (const control of Array.from(footer.querySelectorAll('a, button'))) {
      const r = control.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = (control.textContent ?? '').trim().slice(0, 30);
      const under = toasts.some(
        (t) => r.left < t.right && t.left < r.right && r.top < t.bottom && t.top < r.bottom,
      );
      const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const reached = hit !== null && (hit === control || control.contains(hit));
      if (under || !reached || r.bottom > win.innerHeight)
        covered.push(`${name} @${Math.round(r.top)}-${Math.round(r.bottom)}`);
    }
    return { footer: true, covered };
  });
}

const SIZES = [
  { name: 'a desktop', viewport: { width: 1366, height: 768 }, isMobile: false },
  {
    name: 'a laptop at the desktop breakpoint',
    viewport: { width: 1024, height: 640 },
    isMobile: false,
  },
  { name: 'a phone', viewport: { width: 390, height: 844 }, isMobile: true },
  { name: 'a short phone', viewport: { width: 320, height: 568 }, isMobile: true },
  // f-1: a touch screen at the desktop layout (lg).
  { name: 'an iPad held sideways', viewport: { width: 1180, height: 820 }, isMobile: true },
];

/** Does the page match this media query? */
const matches = (page: Page, query: string) =>
  page.evaluate(
    (q) =>
      (globalThis as unknown as { matchMedia: (q: string) => { matches: boolean } }).matchMedia(q)
        .matches,
    query,
  );

/** The page's own box for the sign-in button (the mock Google button in the mock app). */
async function googleButtonBox(page: Page) {
  const box = await page.getByRole('button', { name: /Continue with Google/ }).boundingBox();
  expect(box, 'the sign-in button').not.toBeNull();
  return box!;
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.isMobile });

    test(`the sign-in footer can be reached with a toast up (${size.viewport.width} x ${size.viewport.height})`, async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a signed-in mock student');
      await signInPageWithToast(page);
      if (size.viewport.width >= 1024 && size.isMobile) {
        // The case f-1 is about: the desktop layout on a touch screen.
        expect(await matches(page, '(pointer: coarse)'), 'a touch screen').toBe(true);
        expect(await matches(page, '(width >= 64rem)'), 'the desktop layout').toBe(true);
      }
      const result = await coveredFooterControls(page);
      expect(result.footer).toBe(true);
      expect(result.covered, 'footer links under the toast').toEqual([]);
    });

    // f-5: the desktop layout only (below lg the room is a spacer at the end of the page, under
    // everything, so nothing moves there by design).
    if (size.viewport.width >= 1024) {
      test(`the Google button stays put as a toast comes and goes (${size.viewport.width} x ${size.viewport.height})`, async ({
        page,
      }) => {
        test.skip(!MOCKS, 'Needs a signed-in mock student');
        await signInPageWithToast(page);
        const withToast = await googleButtonBox(page);
        await page.getByRole('button', { name: 'Dismiss message' }).click();
        await expect(page.getByText(SESSION_ENDED)).toBeHidden();
        await expect.poll(() => toastSpace(page)).toBe('');
        const without = await googleButtonBox(page);
        expect(Math.abs(withToast.y - without.y), 'how far the button moved').toBeLessThan(1);
        expect(Math.abs(withToast.x - without.x)).toBeLessThan(1);
      });
    }
  });
}

/** `--toast-space` on <html> as written ('' while no toast shows). */
const toastSpace = (page: Page) =>
  page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { style: { getPropertyValue: (n: string) => string } } };
      }
    ).document.documentElement.style
      .getPropertyValue('--toast-space')
      .trim(),
  );

/** What `--toast-space` comes to in px on this page, measured with a probe box (0 if unset). */
const toastRoomPx = (page: Page) =>
  page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: {
          createElement: (t: string) => { style: { cssText: string }; offsetHeight: number };
          body: { append: (e: unknown) => void; removeChild: (e: unknown) => void };
        };
      }
    ).document;
    const probe = doc.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;height:var(--toast-space,0px)';
    doc.body.append(probe);
    const px = probe.offsetHeight;
    doc.body.removeChild(probe);
    return px;
  });

test('the room goes when the toast goes, and the page is as before', async ({ page }) => {
  test.skip(!MOCKS, 'Needs a signed-in mock student');
  await page.setViewportSize({ width: 1366, height: 768 });
  const toast = await signInPageWithToast(page);
  // From the top of the toast to the bottom of the screen, and 12 px more.
  const box = (await page
    .locator('[aria-live] > div')
    .filter({ hasText: SESSION_ENDED })
    .boundingBox())!;
  expect(Math.abs((await toastRoomPx(page)) - (768 - box.y + 12))).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Dismiss message' }).click();
  await expect(toast).toBeHidden();
  await expect.poll(() => toastSpace(page)).toBe('');
  expect(await toastRoomPx(page)).toBe(0);
});

/*
 * f-2: an error toast stays until it is dismissed, so it is still up after the page under it
 * changes. The toasts' stack then moves (bottom tabs or a decision bar lift it by --toast-offset)
 * without changing size, and the room must follow.
 */

/** In the page: the app's own copy of a module, as the page loaded it (see install-card-retry). */
const APP_MODULE = `
  const loaded = (path) => performance.getEntriesByType('resource').map((e) => e.name)
    .find((name) => name.split('?')[0].endsWith(path));
  window.__appModule = (path) => import(loaded(path));
`;

/** Lets the dev server's module list fit in the timing buffer the lookup above reads. */
const ROOMY_TIMING = `performance.setResourceTimingBufferSize?.(5000);`;

/** Runs `body` (module code, with `appModule(path)`) in the page and waits until it is done. */
async function inPage(page: Page, body: string) {
  await page.addScriptTag({
    type: 'module',
    content: `${APP_MODULE}
      const appModule = window.__appModule;
      window.__inPageDone = false;
      ${body}
      window.__inPageDone = true;`,
  });
  await page.waitForFunction(
    () => (globalThis as { __inPageDone?: boolean }).__inPageDone,
    undefined,
    {
      timeout: 20_000,
    },
  );
}

/** Scrolls the page to its end; then where the toast's top and the page's last content are. */
function endOfPage(page: Page) {
  return page.evaluate(() => {
    const win = globalThis as unknown as Omit<PageWindow, 'getComputedStyle'> & {
      scrollTo: (x: number, y: number) => void;
      getComputedStyle: (e: unknown) => { paddingBottom: string };
    };
    const doc = win.document;
    const root = doc.scrollingElement;
    if (root) root.scrollTop = root.scrollHeight;
    win.scrollTo(0, 1e6);
    const main = doc.querySelector('main#main')!;
    const toasts = Array.from(doc.querySelectorAll('[aria-live] > div')).map((t) =>
      t.getBoundingClientRect(),
    );
    const toastTop = Math.min(...toasts.map((t) => t.top));
    const box = main.getBoundingClientRect();
    const contentBottom = box.bottom - parseFloat(win.getComputedStyle(main).paddingBottom);
    const rows = main.querySelectorAll('table tbody tr');
    const lastRow = rows.length ? rows[rows.length - 1].getBoundingClientRect().bottom : null;
    return { toastTop, contentBottom, lastRow, innerHeight: win.innerHeight };
  });
}

const COULD_NOT_LOAD = /^Couldn.t load the install steps\./;

test('a toast that stays, from sign-in to Book a court: the last row still scrolls above it', async ({
  page,
}) => {
  test.skip(!MOCKS, 'Needs the mock backend');
  await page.addInitScript(`
    ${ROOMY_TIMING}
    if (!sessionStorage.getItem('persona-set')) {
      localStorage.setItem('au-mock-persona', 'signed_out');
      sessionStorage.setItem('persona-set', '1');
    }
    sessionStorage.setItem('install-prompt-shown-this-session', '1');
  `);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  // The error toast that stays until it is dismissed, on the sign-in page: "Install the app" asked
  // for while the card's code cannot load (refused by the app's own mock worker, as offline).
  // A Chrome-like install offer first, so the card has something to show in every engine.
  await inPage(
    page,
    `
    const { worker } = await appModule('/src/mocks/browser.ts');
    const { http, HttpResponse } = await appModule('/node_modules/.vite/deps/msw.js');
    worker.use(http.get('*/src/features/install/InstallSheetPanel.tsx', () => HttpResponse.error()));
    const install = await appModule('/src/features/install/installPrompt.ts');
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: new Promise(() => {}),
    }));
    install.requestInstallSheet();
  `,
  );
  const toast = page.getByText(COULD_NOT_LOAD);
  await expect(toast).toBeVisible({ timeout: 20_000 });
  const onLogin = await endOfPage(page);

  await page.getByRole('button', { name: /Continue with Google/ }).click();
  await expect(page).toHaveURL(/\/book$/, { timeout: 30_000 });
  await expect(page.getByRole('table', { name: /courts and times/ })).toBeVisible({
    timeout: 60_000,
  });
  await expect(toast).toBeVisible();
  // The bottom tabs lifted the toasts (64 px), with nothing about them resized.
  await expect
    .poll(async () => (await endOfPage(page)).toastTop)
    .toBeLessThan(onLogin.toastTop - 60);
  const end = await endOfPage(page);
  expect(end.lastRow, "the board's last row").not.toBeNull();
  expect(end.lastRow!, 'the last row is clear of the toast').toBeLessThanOrEqual(end.toastTop);
  expect(end.contentBottom, 'the page ends above the toast').toBeLessThanOrEqual(end.toastTop);
});

test("an ID check's decision bar appears under an error toast: the page still ends above it", async ({
  page,
}) => {
  test.skip(!MOCKS, 'Needs the mock backend');
  await page.addInitScript(`
    ${ROOMY_TIMING}
    if (!sessionStorage.getItem('persona-set')) {
      localStorage.setItem('au-mock-persona', 'admin');
      sessionStorage.setItem('persona-set', '1');
    }
    sessionStorage.setItem('install-prompt-shown-this-session', '1');
  `);
  await page.goto('/admin/history');
  await expect(page.getByRole('heading', { level: 1, name: /History/ })).toBeVisible({
    timeout: 120_000,
  });
  // The spreadsheet download fails on the server's side: an error toast, which stays.
  await inPage(
    page,
    `
    const { worker } = await appModule('/src/mocks/browser.ts');
    const { http, HttpResponse } = await appModule('/node_modules/.vite/deps/msw.js');
    worker.use(http.get('*/api/v1/admin/bookings/history', ({ request }) =>
      new URL(request.url).searchParams.has('format')
        ? HttpResponse.json({ error_code: 'SERVER_ERROR', message: 'x' }, { status: 500 })
        : undefined,
    ));
  `,
  );
  await page.getByRole('button', { name: 'Download spreadsheet' }).click();
  const toast = page.locator('[aria-live="assertive"] > div');
  await expect(toast).toBeVisible({ timeout: 20_000 });
  const onHistory = await endOfPage(page);

  // ID checks on a phone: the first waiting student, with Reject… / Approve fixed above the tabs.
  await page.locator('[data-bottom-tabs]').getByRole('link', { name: /^IDs/ }).click();
  await expect(page.locator('[data-action-bar]').first()).toBeVisible({ timeout: 30_000 });
  await expect(toast).toBeVisible();
  // The decision bar lifted the toasts (77 px), with nothing about them resized.
  await expect
    .poll(async () => (await endOfPage(page)).toastTop)
    .toBeLessThan(onHistory.toastTop - 70);
  const end = await endOfPage(page);
  expect(end.contentBottom, 'the page ends above the toast').toBeLessThanOrEqual(end.toastTop);
});

/* Round 3 (26 Dec 2026): the desktop sign-in page, scrolled, with classic scrollbars, at 1024 x 600. */

/** The sign-in column (the box that scrolls from lg) and what is in it, as now drawn. */
const columnState = (page: Page) =>
  page.evaluate(() => {
    const doc = (globalThis as unknown as PageWindow).document;
    const main = doc.querySelector('main#main')!;
    const button = Array.from(doc.querySelectorAll('button')).find((b) =>
      /Continue with Google/.test(b.textContent ?? ''),
    )!;
    const box = button.getBoundingClientRect();
    return {
      scrollTop: main.scrollTop,
      overflow: main.scrollHeight - main.clientHeight,
      width: main.clientWidth,
      button: { x: box.left, y: box.top, width: box.width },
      footerTop: doc.querySelector('main footer')!.getBoundingClientRect().top,
    };
  });

/** Scrolls the sign-in column as far down as it goes (a wheel or a trackpad would). */
const scrollColumnToEnd = (page: Page) =>
  page.evaluate(() => {
    const main = (globalThis as unknown as PageWindow).document.querySelector('main#main')!;
    main.scrollTop = main.scrollHeight;
  });

/**
 * The pointer goes onto the Google button (not onto the toast) and the session toast's countdown,
 * held so far (signInPageWithToast), runs out: the toast goes by itself, as in the field.
 */
async function sessionToastTimesOut(page: Page) {
  const button = await page.getByRole('button', { name: /Continue with Google/ }).boundingBox();
  // A plain move: hover() would scroll the button into view first.
  if (button) await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.evaluate((text) => {
    const doc = (globalThis as unknown as PageWindow).document;
    const body = doc.querySelector('body');
    for (const card of Array.from(doc.querySelectorAll('[aria-live] > div'))) {
      if (!(card.textContent ?? '').includes(text)) continue;
      // The pointer leaves the toast (React's mouseleave comes from mouseout).
      const MouseEventType = (
        globalThis as unknown as {
          MouseEvent: new (
            type: string,
            init: { bubbles: boolean; relatedTarget: unknown },
          ) => object;
        }
      ).MouseEvent;
      (card as unknown as { dispatchEvent: (e: object) => boolean }).dispatchEvent(
        new MouseEventType('mouseout', { bubbles: true, relatedTarget: body }),
      );
    }
  }, SESSION_ENDED);
  await expect(page.getByText(SESSION_ENDED)).toBeHidden({ timeout: 10_000 });
  // GoogleSignInButton waits 200 ms after a resize before it draws the button again.
  await page.waitForTimeout(400);
}

/** A second toast that stays: "Install the app" asked for while the card's code cannot load. */
async function addInstallErrorToast(page: Page) {
  await inPage(
    page,
    `
    const { worker } = await appModule('/src/mocks/browser.ts');
    const { http, HttpResponse } = await appModule('/node_modules/.vite/deps/msw.js');
    worker.use(http.get('*/src/features/install/InstallSheetPanel.tsx', () => HttpResponse.error()));
    const install = await appModule('/src/features/install/installPrompt.ts');
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: new Promise(() => {}),
    }));
    install.requestInstallSheet();
  `,
  );
  await expect(page.getByText(COULD_NOT_LOAD)).toBeVisible({ timeout: 20_000 });
}

/** Does a scrollbar take room in this browser (classic), or float over the page (overlay)? */
const scrollbarsTakeRoom = (page: Page) =>
  page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: {
          createElement: (t: string) => {
            style: { cssText: string };
            offsetWidth: number;
            clientWidth: number;
          };
          body: { append: (e: unknown) => void; removeChild: (e: unknown) => void };
        };
      }
    ).document;
    const probe = doc.createElement('div');
    probe.style.cssText = 'position:absolute;width:100px;height:50px;overflow-y:scroll';
    doc.body.append(probe);
    const room = probe.offsetWidth - probe.clientWidth;
    doc.body.removeChild(probe);
    return room;
  });

/** A desktop Chrome of its own that draws classic scrollbars, as on Windows. */
async function classicScrollbarsChrome(
  launch: () => Promise<Browser>,
  baseURL: string | undefined,
  viewport: { width: number; height: number },
) {
  const browser = await launch();
  // Not a phone: Playwright gives a context made in a test the project's device (Pixel 7, with
  // overlay scrollbars) unless told otherwise.
  const context = await browser.newContext({
    baseURL,
    viewport,
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
    userAgent: undefined,
    serviceWorkers: 'allow',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
  });
  const page = await context.newPage();
  return { browser, page };
}

for (const viewport of [
  { width: 1024, height: 640 },
  { width: 1200, height: 700 },
]) {
  test(`classic scrollbars: the column keeps its width and the Google button its place as a toast comes and goes (${viewport.width} x ${viewport.height})`, async ({
    playwright,
    browserName,
    channel,
    baseURL,
  }) => {
    test.skip(!MOCKS, 'Needs a signed-in mock student');
    test.skip(browserName !== 'chromium', 'Classic scrollbars: Chrome and Edge on Windows');
    const { browser, page } = await classicScrollbarsChrome(
      () => playwright.chromium.launch({ channel, ignoreDefaultArgs: ['--hide-scrollbars'] }),
      baseURL,
      viewport,
    );
    try {
      await page.goto('/');
      expect(
        await scrollbarsTakeRoom(page),
        'this Chrome draws classic scrollbars',
      ).toBeGreaterThan(0);
      await signInPageWithToast(page);
      const withToast = await columnState(page);
      await sessionToastTimesOut(page);
      await expect.poll(() => toastSpace(page)).toBe('');
      const without = await columnState(page);
      // Google draws its button to the column's width: a new width is a new button (a new
      // iframe from accounts.google.com, blank until it loads).
      expect(without.width, "the column's width").toBe(withToast.width);
      expect(without.button.width, "the button's width").toBeCloseTo(withToast.button.width, 0);
      expect(Math.abs(without.button.y - withToast.button.y), 'how far it moved').toBeLessThan(1);
      expect(Math.abs(without.button.x - withToast.button.x)).toBeLessThan(1);
    } finally {
      await browser.close();
    }
  });
}

for (const toasts of [1, 2]) {
  test.describe(`a short laptop (1024 x 640), ${toasts === 1 ? 'one toast' : 'two toasts'}`, () => {
    test.use({ viewport: { width: 1024, height: 640 }, isMobile: false, hasTouch: false });

    test('the column scrolled while the toast is up: the Google button stays when it goes', async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a signed-in mock student');
      await page.addInitScript(ROOMY_TIMING);
      await signInPageWithToast(page);
      if (toasts === 2) await addInstallErrorToast(page);
      const before = await columnState(page);
      expect(before.overflow, 'the room makes the column scroll').toBeGreaterThan(0);
      await scrollColumnToEnd(page);
      const scrolled = await columnState(page);
      expect(scrolled.scrollTop, 'scrolled to the end').toBeGreaterThan(0);
      await sessionToastTimesOut(page);
      const after = await columnState(page);
      expect(after.scrollTop, 'the column was not pulled back').toBeCloseTo(scrolled.scrollTop, 0);
      expect(Math.abs(after.button.y - scrolled.button.y), 'how far the button moved').toBeLessThan(
        1,
      );
      // (The footer goes back down by what it rose to clear the toast: that is the room.)
      // Scrolled back up, the column is as it was without a toast: no room is kept for nothing.
      await page.evaluate(() => {
        (globalThis as unknown as PageWindow).document.querySelector('main#main')!.scrollTop = 0;
      });
      if (toasts === 1) {
        await expect.poll(async () => (await columnState(page)).overflow).toBe(0);
        expect((await columnState(page)).button.y).toBeCloseTo(before.button.y, 0);
      }
    });
  });
}

// Larger text with the desktop layout (lg is 64rem: 1536 px at 150%): the column is taller than
// the screen without any toast, and the reader has scrolled to its end.
test.describe('150% text on a desktop (1600 x 520), the column scrolled to its end', () => {
  test.use({ viewport: { width: 1600, height: 520 }, isMobile: false, hasTouch: false });

  test('nothing moves when the toast goes', async ({ page }) => {
    test.skip(!MOCKS, 'Needs a signed-in mock student');
    // On <html> once it is there (WebKit runs this before it exists).
    await page.addInitScript(`
      const larger = () => { document.documentElement.style.fontSize = '150%'; };
      if (document.documentElement) larger();
      else document.addEventListener('DOMContentLoaded', larger, { once: true });
    `);
    await signInPageWithToast(page);
    expect(
      await page.evaluate(
        () =>
          (
            globalThis as unknown as {
              getComputedStyle: (e: unknown) => { fontSize: string };
              document: { documentElement: unknown };
            }
          ).getComputedStyle(
            (globalThis as unknown as { document: { documentElement: unknown } }).document
              .documentElement,
          ).fontSize,
      ),
      '150% text',
    ).toBe('24px');
    expect(await matches(page, '(width >= 64rem)'), 'the desktop layout').toBe(true);
    // Taller than the screen without the toast's room (the room's own box spills out in full).
    const ownOverflow = await page.evaluate(() => {
      const doc = (globalThis as unknown as PageWindow).document;
      const main = doc.querySelector('main#main')!;
      const room = doc.querySelector('[data-toast-room] > div') as unknown as {
        offsetHeight: number;
      };
      return main.scrollHeight - room.offsetHeight - main.clientHeight;
    });
    expect(ownOverflow, 'taller than the screen without a toast').toBeGreaterThan(0);
    await scrollColumnToEnd(page);
    const scrolled = await columnState(page);
    await sessionToastTimesOut(page);
    const after = await columnState(page);
    expect(after.scrollTop, 'the column was not pulled back').toBeCloseTo(scrolled.scrollTop, 0);
    expect(Math.abs(after.footerTop - scrolled.footerTop), 'how far the footer moved').toBeLessThan(
      1,
    );
  });
});

/** The sign-in page signed out, with a Chrome-like install offer: "Install the app" shows. */
async function signInPageWithInstallLink(page: Page) {
  await page.addInitScript(`
    localStorage.setItem('au-mock-persona', 'signed_out');
    sessionStorage.setItem('install-prompt-shown-this-session', '1');
  `);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => {
    const win = globalThis as unknown as PageWindow & {
      dispatchEvent: (e: object) => boolean;
    };
    win.dispatchEvent(
      Object.assign(new win.Event('beforeinstallprompt'), {
        prompt: () => Promise.resolve(),
        userChoice: new Promise(() => {}),
      }),
    );
  });
  await expect(page.getByRole('button', { name: 'Install the app' })).toBeVisible();
}

test.describe('a 1024 x 600 window', () => {
  test.use({ viewport: { width: 1024, height: 600 }, isMobile: false, hasTouch: false });

  test('the logo, the card and the footer fit without scrolling, "Install the app" too', async ({
    page,
  }) => {
    test.skip(!MOCKS, 'Needs the mock backend');
    await signInPageWithInstallLink(page);
    expect((await columnState(page)).overflow, 'how far the column scrolls').toBeLessThanOrEqual(0);
  });

  test('with classic scrollbars too', async ({ playwright, browserName, channel, baseURL }) => {
    test.skip(!MOCKS, 'Needs the mock backend');
    test.skip(browserName !== 'chromium', 'Classic scrollbars: Chrome and Edge on Windows');
    const { browser, page } = await classicScrollbarsChrome(
      () => playwright.chromium.launch({ channel, ignoreDefaultArgs: ['--hide-scrollbars'] }),
      baseURL,
      { width: 1024, height: 600 },
    );
    try {
      await signInPageWithInstallLink(page);
      expect(await scrollbarsTakeRoom(page)).toBeGreaterThan(0);
      expect((await columnState(page)).overflow, 'how far the column scrolls').toBeLessThanOrEqual(
        0,
      );
    } finally {
      await browser.close();
    }
  });
});
