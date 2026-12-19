import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { myBookings } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, venues } from './helpers/fixtures';
import { expect, serverDay, test } from './helpers/test';

// The last slot of the day: always still ahead while the suite runs (see student-books-court).
const SLOT = '11:00 PM';

/**
 * Journey: an Admin books a court for themselves (ADR-017, 19 Dec 2026). Staff have no ID check;
 * they agree to the same rules as students before their first booking, use the same booking pages
 * and quota, and have a way back to the staff pages.
 */
test.describe.serial('staff book a court for themselves', () => {
  test.beforeAll(() => resetData());

  const slotButton = (page: Page, court: string) =>
    page.getByRole('button', { name: new RegExp(`^${SLOT}, (.*, )?${court}(,|$)`) });

  test('an Admin agrees to the rules, books Table tennis and goes back to the sports office', async ({
    page,
  }) => {
    // Staff still land on the staff pages.
    await signInAs(page, people.admin);
    await expect(page).toHaveURL(/\/admin$/);

    // First booking: the rules come first, then back to Book a court.
    await page.goto('/book');
    await expect(page).toHaveURL(/\/terms\?next=%2Fbook$/);
    await expect(
      page.getByRole('heading', { name: 'Agree to the rules before you book' }),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.getByLabel('I have read and agree to the terms and conditions.').check();
    await page.getByRole('button', { name: 'Agree and continue' }).click();
    await expect(page).toHaveURL(/\/book$/);

    await page.getByRole('button', { name: 'Table tennis', exact: true }).click();
    await slotButton(page, venues.tableTennis).click();
    await page.getByRole('button', { name: 'Book the court' }).click();
    await expect(page.getByRole('heading', { name: "You're in!" })).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.getByRole('button', { name: 'Done' }).click();
    expect(await myBookings(page, venues.tableTennis)).toEqual([
      expect.objectContaining({ start_time: `${serverDay()}T23:00:00+05:30`, status: 'CONFIRMED' }),
    ]);

    // The way back: "Sports office" (desktop top bar, mobile tab); never the student Profile.
    await expect(page.locator('a[href="/profile"]:visible')).toHaveCount(0);
    await page.locator('a[href="/admin"]:visible').first().click();
    await expect(page).toHaveURL(/\/admin$/);
  });

  test('a student never gets a link to the staff pages', async ({ page }) => {
    await signInAs(page, people.ananya, '/book');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    await page.goto('/admin/staff');
    await expect(page).toHaveURL(/\/book$/);
  });
});
