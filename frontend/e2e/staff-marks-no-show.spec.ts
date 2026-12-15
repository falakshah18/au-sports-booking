import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues, knownUntilAudit } from './helpers/a11y';
import { currentSlotStart, rosterPlayers } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expect, test, waitForSlotHeadroom } from './helpers/test';

/** Journey 2: Reception admin marks a no-show on Today; Undo; the freed spot is re-booked. */
test.describe.serial('staff marks a no-show', () => {
  test.beforeAll(async () => {
    // The booking and the Today "now" cell are the slot happening now: finish before it ends.
    await waitForSlotHeadroom();
    resetData();
    seedBooking(people.ananya.email, venues.badminton, 'current');
  });
  test.beforeEach(() => mailpit.clear());

  // Desktop: the "now" cell of the board. Mobile: the Badminton game in the "Now" list.
  const currentCell = (page: Page, isMobile: boolean) =>
    page.getByRole('button', {
      name: isMobile ? /^Badminton \S+ Badminton Court 1/ : /Badminton Court 1, .*\(now\)/,
    });

  /** What the server stored for the slot happening now on Badminton Court 1. */
  const roster = (page: Page) => rosterPlayers(page, venues.badminton, currentSlotStart());

  async function openRoster(page: Page, isMobile: boolean) {
    await signInAs(page, people.reception, '/admin/today');
    await currentCell(page, isMobile).click();
    await expect(page.getByRole('list', { name: 'Players' })).toContainText(people.ananya.name);
  }

  test('No-show frees the spot and Undo restores it', async ({ page, isMobile }) => {
    await openRoster(page, isMobile);
    await expectNoSeriousA11yIssues(page, knownUntilAudit.todayBoard);

    await page.getByRole('button', { name: `No-show, ${people.ananya.name}` }).click();
    await expect(page.getByText('1 spot free')).toBeVisible();
    if (!isMobile) await expect(currentCell(page, isMobile)).toContainText('0/1');
    expect(await roster(page)).toEqual([{ name: people.ananya.name, status: 'NO_SHOW' }]);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(
      page.getByText(`No-show undone. ${people.ananya.name} has their spot back.`),
    ).toBeVisible();
    await expect(page.getByText('1 spot free')).toBeHidden();
    if (!isMobile) await expect(currentCell(page, isMobile)).toContainText('1/1');
    expect(await roster(page)).toEqual([{ name: people.ananya.name, status: 'CONFIRMED' }]);
  });

  test('a second student books the freed spot and Undo then says the spot is taken', async ({
    page,
    isMobile,
  }) => {
    await openRoster(page, isMobile);
    await page.getByRole('button', { name: `No-show, ${people.ananya.name}` }).click();
    await expect(page.getByText('1 spot free')).toBeVisible();

    seedBooking(people.rohan.email, venues.badminton, 'current');

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(
      page.getByText("That spot has been taken, so the no-show can't be undone.").first(),
    ).toBeVisible();
    // The undo was refused: the second student keeps the spot, the first stays a no-show.
    expect(await roster(page)).toEqual([
      { name: people.rohan.name, status: 'CONFIRMED' },
      { name: people.ananya.name, status: 'NO_SHOW' },
    ]);
  });

  test('View only sees the roster with no buttons', async ({ page, isMobile }) => {
    await signInAs(page, people.viewOnly, '/admin/today');
    await currentCell(page, isMobile).click();
    await expect(page.getByRole('list', { name: 'Players' })).toBeVisible();
    await expect(page.getByRole('button', { name: /No-show/ })).toHaveCount(0);
    await expect(
      page
        .getByText("You can view bookings and reports but can't make changes.")
        .locator('visible=true')
        .first(),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page, knownUntilAudit.todayBoard);
  });
});
