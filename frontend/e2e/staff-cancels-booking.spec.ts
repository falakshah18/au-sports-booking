import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues, waitForAnimations } from './helpers/a11y';
import { bookerId, currentSlotStart, rosterPlayers } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expectNoShortNameInEmail } from './helpers/naming';
import { asSuperAdmin, emailQueueDrained, expectOnlyEmailTo } from './helpers/outbox';
import { expect, newContext, test, waitForSlotHeadroom } from './helpers/test';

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

  async function openBooking(page: Page, isMobile: boolean, staff = people.admin) {
    await signInAs(page, staff, '/admin/today');
    await currentCell(page, isMobile).click();
    await expect(page.getByText(people.ananya.name).first()).toBeVisible();
  }

  /**
   * 22 Dec 2026: the slot panel (the desktop side panel, the phone sheet) shows the booker's ID
   * card, front and back side by side, under their email, for staff who check IDs, so the person
   * at the court can be matched to the booking.
   */
  async function expectBookerIdCard(page: Page, person: { name: string; email: string }) {
    const email = page.getByText(person.email, { exact: true }).locator('visible=true');
    await expect(email).toHaveCount(1);
    const front = page.getByRole('img', { name: `Front of ${person.name}'s ID card` });
    const back = page.getByRole('img', { name: `Back of ${person.name}'s ID card` });
    for (const photo of [front, back]) {
      await expect(photo).toBeVisible();
      await expect
        .poll(() =>
          photo.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth),
        )
        .toBeGreaterThan(0);
    }
    // The phone sheet slides up for 180ms; measured mid-slide, the two boxes below can be taken
    // on different frames and differ by 2–3px (CI did exactly that, twice).
    await waitForAnimations(page);
    const [mail, f, b] = [
      await email.boundingBox(),
      await front.boundingBox(),
      await back.boundingBox(),
    ];
    expect(mail && f && b, 'the email and both photos are drawn').toBeTruthy();
    expect(f!.y).toBeGreaterThan(mail!.y); // under the email
    expect(Math.abs(f!.y - b!.y)).toBeLessThan(2); // side by side
    expect(b!.x).toBeGreaterThan(f!.x);
    await expect(
      page.getByRole('button', {
        name: new RegExp(`^Zoom\\s*:\\s*Back of ${person.name}'s ID card$`),
      }),
    ).toBeVisible();
  }

  for (const staff of [people.admin, people.superAdmin]) {
    test(`the slot panel shows the booker's ID card to ${staff === people.admin ? 'an Admin' : 'a Super admin'}`, async ({
      page,
      isMobile,
    }) => {
      await openBooking(page, isMobile, staff);
      await expectBookerIdCard(page, people.ananya);
      await expectNoSeriousA11yIssues(page);
    });
  }

  // Breaking it: the photos behind that panel are for staff who check IDs only, and never cached.
  test("nobody but ID-checking staff can load the booker's ID photos", async ({
    page,
    browser,
    baseURL,
  }) => {
    await signInAs(page, people.admin, '/admin/today');
    const id = await bookerId(page, venues.badminton, currentSlotStart());
    const photo = (side: string) => `/api/v1/admin/users/${id}/id-card/${side}`;

    for (const side of ['front', 'back']) {
      const response = await page.request.get(photo(side));
      expect(response.status(), `${side} for an Admin`).toBe(200);
      expect(response.headers()['content-type']).toBe('image/webp');
      expect(response.headers()['cache-control']).toContain('no-store');
    }
    // Not a side, or a made-up person: the same 404, nothing about what exists.
    expect((await page.request.get(photo('selfie'))).status()).toBe(404);
    expect(
      (
        await page.request.get(
          '/api/v1/admin/users/00000000-0000-4000-8000-000000000000/id-card/front',
        )
      ).status(),
    ).toBe(404);

    // Another student (even the booker's friend) and a signed-out visitor get nothing.
    const other = await newContext(browser, { baseURL });
    const student = await other.newPage();
    await signInAs(student, people.rohan, '/my-bookings');
    expect((await student.request.get(photo('front'))).status()).toBe(403);
    await other.close();
    const visitor = await newContext(browser, { baseURL });
    expect((await visitor.request.get(photo('front'))).status()).toBe(401);
    await visitor.close();
  });

  test('an Admin cancels the booking with a reason: the court is available and the student gets one email', async ({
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
    expectNoShortNameInEmail(email);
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
