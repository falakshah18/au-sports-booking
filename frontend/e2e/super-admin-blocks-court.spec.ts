import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { myBookings } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expectNoShortNameInEmail } from './helpers/naming';
import { expect, newContext, serverDay, test } from './helpers/test';

const REASON = 'WSP practice';

/** Journey 3: a Super admin blocks two courts tomorrow 10:00-11:00 and the bookings are cancelled. */
test.describe.serial('super admin blocks a court', () => {
  test.beforeAll(() => {
    resetData();
    seedBooking(people.ananya.email, venues.badminton, 'tomorrow-10:00');
    seedBooking(people.rohan.email, venues.tableTennis, 'tomorrow-10:00');
  });
  test.beforeEach(() => mailpit.clear());

  /** Desktop: one panel. Mobile: a three-step wizard. Both end on the same save button. */
  async function fillBlock(page: Page, isMobile: boolean) {
    // With no blocks yet the desktop page already shows the New block panel.
    // Wait for whichever the loaded page shows (no networkidle: the page polls).
    const picker = page.getByRole('button', { name: 'Badminton Badminton Court 1' });
    const newBlock = page.getByRole('button', { name: 'New block', exact: true }).first();
    await expect(picker.or(newBlock).first()).toBeVisible();
    if (!(await picker.isVisible())) await newBlock.click();
    const next = async (name: string) => {
      if (isMobile) await page.getByRole('button', { name }).click();
    };
    await picker.click();
    await page.getByRole('button', { name: 'Table tennis Table tennis Table 1' }).click();
    await next('Next: when');
    await page.getByLabel('First day').fill(serverDay(1));
    await page.getByLabel('Starts').fill('10:00');
    await page.getByLabel('Ends').fill('11:00');
    await next('Next: reason & check');
    await page.getByLabel('Reason students will see').fill(REASON);
  }

  test('the clash check counts the bookings, saving cancels them and emails each student once', async ({
    page,
    browser,
    baseURL,
    isMobile,
  }) => {
    await signInAs(page, people.superAdmin, '/admin/blocks');
    await fillBlock(page, isMobile);

    await expect(page.getByText('2 students have booked these times')).toBeVisible();
    const save = page.getByRole('button', { name: 'Block & cancel 2 bookings' });
    await expect(save).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await save.click();
    await expect(page.getByText(REASON).first()).toBeVisible();

    for (const student of [people.ananya, people.rohan]) {
      const context = await newContext(browser, { baseURL });
      const studentPage = await context.newPage();
      await signInAs(studentPage, student, '/my-bookings');
      await expect(studentPage.getByText('Cancelled by the Sports Office').first()).toBeVisible();
      await expect(studentPage.getByText(REASON).first()).toBeVisible();
      await expectNoSeriousA11yIssues(studentPage);
      const court = student === people.ananya ? venues.badminton : venues.tableTennis;
      expect(await myBookings(studentPage, court)).toEqual([
        expect.objectContaining({ status: 'CANCELLED_BY_ADMIN', cancellation_reason: REASON }),
      ]);
      await context.close();
    }

    for (const student of [people.ananya, people.rohan]) {
      const email = await mailpit.waitFor({ to: student.email, subjectContains: 'cancelled' });
      expect(email.text).toContain(REASON);
      expectNoShortNameInEmail(email);
    }
    // Counted once both are in, so a duplicate sent just after the first has had time to arrive.
    for (const student of [people.ananya, people.rohan]) {
      expect(await mailpit.find(student.email)).toHaveLength(1);
    }
  });

  test('an Admin can open Block courts too', async ({ page }) => {
    await signInAs(page, people.admin, '/admin/blocks');
    await expect(page.getByRole('heading', { name: 'Block courts' })).toBeVisible();
    await expect(
      page
        .getByText('Which courts?')
        .or(page.getByRole('button', { name: 'New block', exact: true }))
        .first(),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });
});
