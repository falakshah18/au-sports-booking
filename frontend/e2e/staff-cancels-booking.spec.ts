import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { currentSlotStart, rosterPlayers } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { asSuperAdmin, emailQueueDrained, expectOnlyEmailTo } from './helpers/outbox';
import { expect, test, waitForSlotHeadroom } from './helpers/test';

const CANCEL_REASON = 'The court floor is being repaired';

/**
 * Journey 2: a staff member cancels a booking on Today with a reason; the student gets one email
 * and the court is free again (#87). Every staff member (Super admin and Admin) can do it. There
 * is no no-show: a booking that is not played just stays in the history.
 */
test.describe.serial('staff cancels a booking', () => {
  test.beforeAll(async () => {
    // The booking and the Today "now" cell are the slot happening now: finish before it ends.
    await waitForSlotHeadroom();
    resetData();
    seedBooking(people.ananya.email, venues.badminton, 'current');
  });
  test.beforeEach(async () => {
    // Let anything the previous test queued arrive first, so it cannot land after the clear.
    await asSuperAdmin(emailQueueDrained);
    await mailpit.clear();
  });

  // Desktop: the "now" cell of the board. Mobile: the Badminton game in the "Now" list.
  const currentCell = (page: Page, isMobile: boolean) =>
    page.getByRole('button', {
      name: isMobile ? /Badminton Court 1.*Booked by/ : /Badminton Court 1, .*\(now\)/,
    });

  /** Who the server holds the slot happening now on Badminton Court 1 for. */
  const roster = (page: Page) => rosterPlayers(page, venues.badminton, currentSlotStart());

  async function openBooking(page: Page, isMobile: boolean) {
    await signInAs(page, people.admin, '/admin/today');
    await currentCell(page, isMobile).click();
    await expect(page.getByText(people.ananya.name).first()).toBeVisible();
  }

  test('an Admin cancels the booking with a reason: the court is free and the student gets one email', async ({
    page,
    isMobile,
  }) => {
    await openBooking(page, isMobile);
    await expectNoSeriousA11yIssues(page);
    await page.getByRole('button', { name: 'Cancel this booking…' }).click();
    const sheet = page.getByRole('alertdialog', { name: "Cancel Ananya's booking?" });
    await sheet.getByLabel('Reason the student will see').fill(CANCEL_REASON);
    await sheet.getByRole('button', { name: "Cancel Ananya's booking" }).click();

    await expect(sheet).toBeHidden();
    expect(await roster(page)).toEqual([]);

    const email = await mailpit.waitFor({
      to: people.ananya.email,
      subjectContains: 'was cancelled',
    });
    expect(email.subject).toMatch(/^Your Badminton booking on .* was cancelled$/);
    expect(email.text).toContain('Hi Ananya,');
    expect(email.text).toContain('The sports office cancelled your booking:');
    expect(email.text).toContain('Badminton Court 1');
    expect(email.text).toContain(`Reason: “${CANCEL_REASON}”`);
    // Everything queued has been sent: one email in all, to Ananya only.
    await asSuperAdmin((api) => expectOnlyEmailTo(api, people.ananya.email));
  });

  test('a cancel needs a reason of at least five characters', async ({ page, isMobile }) => {
    // The booking was cancelled above: book it again for the same slot.
    seedBooking(people.rohan.email, venues.badminton, 'current');
    await signInAs(page, people.superAdmin, '/admin/today');
    await currentCell(page, isMobile).click();
    await page.getByRole('button', { name: 'Cancel this booking…' }).click();
    const sheet = page.getByRole('alertdialog', { name: "Cancel Rohan's booking?" });
    await sheet.getByLabel('Reason the student will see').fill('no');
    await sheet.getByRole('button', { name: "Cancel Rohan's booking" }).click();
    await expect(sheet).toBeVisible();
    expect(await roster(page)).toEqual([{ name: people.rohan.name }]);
  });
});
