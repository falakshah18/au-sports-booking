import { expect, test, type Page } from '@playwright/test';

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
 * Runs with `pnpm e2e:mocks` (it needs a mock persona; the scratch run used a config that also
 * matches `layout-*` specs). Page scripts are functions with the few browser members they use
 * typed locally: the e2e project has no DOM types.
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
  // A pointer over a toast keeps it up (ToastProvider pauses its countdown).
  await toast.hover();
  await expect(page.locator('main h1').first()).toBeVisible();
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
];

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.isMobile });

    test(`the sign-in footer can be reached with a toast up (${size.viewport.width} x ${size.viewport.height})`, async ({
      page,
    }) => {
      test.skip(!MOCKS, 'Needs a signed-in mock student');
      await signInPageWithToast(page);
      const result = await coveredFooterControls(page);
      expect(result.footer).toBe(true);
      expect(result.covered, 'footer links under the toast').toEqual([]);
    });
  });
}

test('the room goes when the toast goes, and the page is as before', async ({ page }) => {
  test.skip(!MOCKS, 'Needs a signed-in mock student');
  await page.setViewportSize({ width: 1366, height: 768 });
  const toast = await signInPageWithToast(page);
  const space = () =>
    page.evaluate(() =>
      (
        globalThis as unknown as {
          getComputedStyle: (e: unknown) => { getPropertyValue: (n: string) => string };
          document: { documentElement: unknown };
        }
      )
        .getComputedStyle(
          (globalThis as unknown as { document: { documentElement: unknown } }).document
            .documentElement,
        )
        .getPropertyValue('--toast-space')
        .trim(),
    );
  expect(await space()).toMatch(/^\d+px$/);
  await page.getByRole('button', { name: 'Dismiss message' }).click();
  await expect(toast).toBeHidden();
  await expect.poll(space).toBe('');
});
