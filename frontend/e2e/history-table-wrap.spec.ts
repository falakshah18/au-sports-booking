import { expect, test, type Page } from '@playwright/test';

/*
 * History & export (AD09) at tablet widths, against the mock backend (`pnpm e2e:mocks`).
 *
 * Review of PR #354 (H3, 23 Dec 2026): from a tablet up the table has fixed columns
 * (`md:table-fixed`), which cannot grow, so a long unbroken court name, email or reason must break
 * inside its cell (`wrap-anywhere`) instead of pushing the page sideways. The header stays sticky,
 * so there is no scrolling wrapper to hide an overflow in: the page itself must never be wider
 * than the screen.
 *
 * The long values are written into the mock database the page is using (the same module
 * instance Vite serves to the app), then a search for them asks the mock API again.
 */
const MOCKS = process.env.E2E_MOCKS === '1';
const LONG = 'w'.repeat(90);
const COURT = `Court${'X'.repeat(90)}`;
const SPORT = `Sport${'Y'.repeat(60)}`;
const REASON = `Reason${'r'.repeat(140)}`;

/** The document members the page script below reads (the e2e project has no DOM types). */
interface PageWindow {
  __longNames?: boolean;
  document: { scrollingElement: { scrollWidth: number; clientWidth: number } | null };
}

/** Every student gets an unbroken email, every court and sport an unbroken name. */
async function writeLongValues(page: Page) {
  await page.addScriptTag({
    type: 'module',
    content: `
      import { db } from '/src/mocks/db.ts';
      for (const user of db.users) {
        if (user.role !== 'student') continue;
        user.full_name = null;
        user.email = '${LONG}' + user.id.replace(/[^a-z0-9]/gi, '') + '@ahduni.edu.in';
      }
      for (const venue of db.venues) venue.name = '${COURT}';
      for (const sport of db.sports) sport.name = '${SPORT}';
      for (const booking of db.bookings) {
        if (booking.status !== 'CONFIRMED') booking.cancellation_reason = '${REASON}';
      }
      window.__longNames = true;
    `,
  });
  await page.waitForFunction(() => (globalThis as unknown as PageWindow).__longNames === true);
}

/** The members of a table cell the check below reads. */
interface PageCell {
  scrollWidth: number;
  clientWidth: number;
  textContent: string | null;
}

async function pageOverflow(page: Page) {
  return page.evaluate(() => {
    const root = (globalThis as unknown as PageWindow).document.scrollingElement!;
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
  });
}

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
]) {
  test(`History at ${viewport.width}x${viewport.height}: long names wrap, the page never scrolls sideways`, async ({
    page,
  }) => {
    test.skip(!MOCKS, 'Writes into the mock backend: `pnpm e2e:mocks`');
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      localStorage.setItem('au-mock-persona', 'super_admin');
    });
    await page.goto('/admin/history');
    await expect(page.getByRole('heading', { name: 'History & export', level: 1 })).toBeVisible({
      timeout: 120_000,
    });
    const table = page.getByRole('table', { name: /^Bookings this week/ });
    await expect(table.getByRole('row').nth(1)).toBeVisible();

    await writeLongValues(page);
    await page.getByPlaceholder('Student name or email').fill(LONG.slice(0, 20));
    const firstRow = table.getByRole('row').nth(1);
    await expect(firstRow).toContainText(LONG);
    await expect(firstRow).toContainText(COURT);
    await expect(table.getByText(REASON).first()).toBeVisible();

    // The table is a real table here (fixed columns), with the header still sticky.
    await expect(table).toHaveCSS('table-layout', 'fixed');
    await expect(table.getByRole('columnheader', { name: 'Court' })).toHaveCSS(
      'position',
      'sticky',
    );

    const { scrollWidth, clientWidth } = await pageOverflow(page);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    // And every cell keeps its text inside itself: nothing spills into the next column.
    const spills = await table
      .locator('tbody td')
      .evaluateAll((cells) =>
        (cells as unknown as PageCell[])
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
          .map((cell) => (cell.textContent ?? '').slice(0, 30)),
      );
    expect(spills).toEqual([]);
  });
}
