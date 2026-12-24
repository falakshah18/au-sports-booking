import { expect, test, type Page } from '@playwright/test';

/*
 * "Install the app" in the sign-in footer on an iPhone, in a real browser (WebKit stands in for
 * Safari on iOS, which has no install API: the footer asks for the card with the steps).
 *
 * Review of #354 (student-9): the card opened at the bottom of the screen while focus stayed on
 * the button under it, and nothing was read out: a VoiceOver user had to swipe past the end of the
 * page to find the steps. Asked for, the card now takes focus (it is read out by its name and its
 * steps); Escape or Close puts focus back on the button. Shown by itself it still takes none.
 *
 * Runs with `pnpm e2e:mocks` (the mock backend) and `pnpm e2e` (the Docker stack); the page is
 * the signed-out sign-in page either way.
 */
test.skip(({ browserName }) => browserName !== 'webkit', 'WebKit stands in for Safari on iOS');

const DELAY_MS = 4000;

/** The browser members the page script below uses (the e2e project has no DOM types). */
interface PageDocument {
  activeElement: { closest: (selector: string) => unknown; blur: () => void } | null;
}

/** An element as the scroll check below sees it. */
interface Box {
  parentElement: Box | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** How far the box that scrolls the sign-in page (not the window: it is a full-height box) is down. */
function scrolledBy(button: ReturnType<typeof footerButton>) {
  return button.evaluate((element) => {
    let box = (element as unknown as Box).parentElement;
    while (box && box.scrollHeight <= box.clientHeight + 2) box = box.parentElement;
    return box ? box.scrollTop : -1;
  });
}

async function open(page: Page) {
  // Mock persona for `pnpm dev:mocks` (ignored by the real stack).
  await page.addInitScript(`localStorage.setItem('au-mock-persona', 'signed_out')`);
  await page.goto('/login');
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 120_000 });
}

const cardOf = (page: Page) => page.getByRole('dialog', { name: 'Install the app' });
const footerButton = (page: Page) => page.getByRole('button', { name: 'Install the app' });

test('"Install the app" moves focus into the card it opens; Escape puts it back on the button', async ({
  page,
}) => {
  await open(page);
  const button = footerButton(page);
  await button.focus();
  await page.keyboard.press('Enter');
  const card = cardOf(page);
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  // Read out by its name and its steps (the browser's icons inline may add spaces).
  await expect(card).toHaveAccessibleDescription(/^Tap Share\s*, then Add to Home Screen\s*\./);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(button).toBeFocused();
});

test('Close puts focus back on "Install the app"', async ({ page }) => {
  await open(page);
  const button = footerButton(page);
  await button.focus();
  await page.keyboard.press('Enter');
  const card = cardOf(page);
  await expect(card).toBeFocused();
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeHidden();
  await expect(button).toBeFocused();
});

test('the card that appears by itself takes no focus', async ({ page }) => {
  await open(page);
  const card = cardOf(page);
  await expect(card).toBeVisible({ timeout: DELAY_MS + 6_000 });
  const insideCard = await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: PageDocument }).document;
    return Boolean(doc.activeElement?.closest('[role="dialog"]'));
  });
  expect(insideCard).toBe(false);
  // Asked for while it shows: focus goes in.
  await footerButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(card).toBeFocused();
});

/*
 * Round 5 (student-r4-3): Safari on an iPhone does not focus a tapped button, so focus came into
 * the card from <body> and closing it went to the sign-in heading, scrolling up to it. Here the
 * taps are clicks that move no focus (dispatchEvent), as Safari's do, with the page scrolled down
 * to the footer.
 */
for (const how of ['Close', 'Escape'] as const) {
  test(`tapped with no focus, then ${how}: focus back on "Install the app", the page not scrolled`, async ({
    page,
  }) => {
    // Short enough that the sign-in page scrolls, and scrolled down to the footer.
    await page.setViewportSize({ width: 393, height: 420 });
    await open(page);
    const button = footerButton(page);
    await button.evaluate((element) => {
      let box = (element as unknown as Box).parentElement;
      while (box && box.scrollHeight <= box.clientHeight + 2) box = box.parentElement;
      if (box) box.scrollTop = box.scrollHeight;
    });
    await page.evaluate(() =>
      (globalThis as unknown as { document: PageDocument }).document.activeElement?.blur(),
    );
    const before = await scrolledBy(button);
    expect(before).toBeGreaterThan(0);
    await button.dispatchEvent('click');
    const card = cardOf(page);
    await expect(card).toBeFocused();
    if (how === 'Close') await card.getByRole('button', { name: 'Close' }).dispatchEvent('click');
    else await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    await expect(button).toBeFocused();
    expect(await scrolledBy(button)).toBe(before);
  });
}
