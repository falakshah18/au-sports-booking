import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { myBookings } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, venues } from './helpers/fixtures';
import { bookButton, fillCompanions, pickSport, showSlot } from './helpers/slots';
import { expect, serverDay, test } from './helpers/test';

/**
 * Journey: an Admin books a court for themselves (ADR-017, 19 Dec 2026). Staff have no ID check;
 * they agree to the same rules as students before their first booking, use the same booking pages
 * and quota, and have a way back to the staff pages.
 */
test.describe.serial('staff book a court for themselves', () => {
  test.beforeAll(() => resetData());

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
    await page
      .getByLabel('I have read and agree to the terms and conditions and the privacy notice.')
      .check();
    await page.getByRole('button', { name: 'Agree and continue' }).click();
    await expect(page).toHaveURL(/\/book$/);

    await pickSport(page, 'Table tennis');
    // The last slot of the day (helpers/slots.ts), on the courts-by-hours board.
    await (await showSlot(page, venues.tableTennis)).click();
    await fillCompanions(page, 1);
    await bookButton(page, venues.tableTennis).click();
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

  // 22 Dec 2026: the Today slot panel shows the booker's ID card, but a staff member's own booking
  // has no ID photos: it shows the Staff mark and no ID card.
  test("Today shows the Admin's own booking with the Staff mark and no ID card", async ({
    page,
    isMobile,
  }) => {
    await signInAs(page, people.superAdmin, '/admin/today');
    if (isMobile) await page.getByText('Later', { exact: true }).click();
    await page
      .getByRole('button', {
        name: isMobile
          ? /Table tennis Table 1.*Booked by Imran Qureshi/
          : /Table tennis Table 1, 11 PM: .*booked by Imran Qureshi \(staff\)/,
      })
      .click();
    await expect(
      page.getByText(people.admin.email, { exact: true }).locator('visible=true'),
    ).toHaveCount(1);
    await expect(page.getByText('Staff', { exact: true }).locator('visible=true')).not.toHaveCount(
      0,
    );
    await expect(page.getByText('ID card', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('img', { name: /ID card$/ })).toHaveCount(0);
  });

  test('a student never gets a link to the staff pages', async ({ page }) => {
    await signInAs(page, people.ananya, '/book');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    await page.goto('/admin/staff');
    await expect(page).toHaveURL(/\/book$/);
  });
});
