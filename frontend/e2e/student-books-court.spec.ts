import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { myBookings } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expect, newContext, serverDay, test } from './helpers/test';

// The last slot of the day. The stack's clock is at most a few hours past noon IST during a run
// (helpers/test.ts, e2e/clock.ts), so this slot is always still ahead.
const SLOT = '11:00 PM';
const fixtures = path.resolve(process.cwd(), 'e2e/fixtures');

/** Journey 1: a new student is approved, books a court, invites a friend and loses a race. */
test.describe.serial('student books a court', () => {
  test.beforeAll(() => resetData());
  test.beforeEach(() => mailpit.clear());

  // The slot's accessible name is "11:00 PM, <state>, <court>, whole court" (#92 a11y audit);
  // match the time and the court wherever the state sits, so a wording change in the state
  // ("Available", "You're in", "Booked") does not break the selector.
  const slotButton = (page: Page, court: string) =>
    page.getByRole('button', { name: new RegExp(`^${SLOT}, (.*, )?${court}(,|$)`) });

  /** A second person in their own browser context, with clipboard access where supported. */
  async function newPerson(
    browser: Browser,
    baseURL: string | undefined,
    person: { email: string; name: string },
    path = '/',
  ): Promise<{ page: Page; context: BrowserContext }> {
    const context = await newContext(browser, { baseURL });
    const page = await context.newPage();
    await signInAs(page, person, path);
    return { page, context };
  }

  test('a new student is approved and /pending turns into /book', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signInAs(page, people.newStudent);
    // First sign-in: the rules gate comes before Your details (#86).
    await expect(page).toHaveURL(/\/terms/);
    await expectNoSeriousA11yIssues(page);
    await page.getByLabel('I have read and agree to the terms and conditions.').check();
    await page.getByRole('button', { name: 'Agree and continue' }).click();
    await expect(page).toHaveURL(/\/onboarding\/details/);
    await expectNoSeriousA11yIssues(page);

    await page.getByLabel('Your programme').selectOption({ label: 'BTech' });
    const year = Number(serverDay().slice(0, 4));
    await page.getByLabel('Year you joined AU').selectOption(String(year - 1));
    await page.getByLabel('Graduation year').selectOption(String(year + 3));
    await page.getByRole('button', { name: 'Next: ID card photos' }).click();

    await expect(page).toHaveURL(/\/onboarding\/photos/);
    await page
      .getByLabel('Front photo of your ID card')
      .setInputFiles(path.join(fixtures, 'id-front.jpg'));
    await page
      .getByLabel('Back photo of your ID card')
      .setInputFiles(path.join(fixtures, 'id-back.jpg'));
    await page.getByLabel(/I agree that AU sports staff can keep these photos/).check();
    await expectNoSeriousA11yIssues(page);
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await expect(page).toHaveURL(/\/pending/);
    await expectNoSeriousA11yIssues(page);

    // Reception approves on ID checks.
    const { page: staff, context } = await newPerson(
      browser,
      baseURL,
      people.reception,
      '/admin/verifications',
    );
    await staff.getByText(people.newStudent.name).first().click();
    await staff.getByRole('button', { name: /^Approve( ID)?$/ }).click();
    await expect(staff.getByText(/Approved\. Neel will get an email/)).toBeVisible();
    await context.close();

    const email = await mailpit.waitFor({
      to: people.newStudent.email,
      subjectContains: 'You can now book',
    });
    expect(email.text).toContain('Neel');

    // No reload: the pending page polls and moves on.
    await expect(page).toHaveURL(/\/book/, { timeout: 30_000 });
  });

  test('books Badminton Court 1, sees it in My bookings and undoes', async ({ page: student }) => {
    await signInAs(student, people.newStudent, '/book');
    await student.getByRole('button', { name: 'Badminton', exact: true }).click();
    await expectNoSeriousA11yIssues(student);

    await slotButton(student, 'Badminton Court 1').click();
    await student.getByRole('button', { name: 'Book my spot' }).click();
    await expect(student.getByRole('heading', { name: "You're in!" })).toBeVisible();
    await expectNoSeriousA11yIssues(student);

    await student.getByRole('button', { name: 'Done' }).click();
    await expect(slotButton(student, 'Badminton Court 1')).toContainText("You're in");
    expect(await myBookings(student, 'Badminton Court 1')).toEqual([
      expect.objectContaining({ start_time: `${serverDay()}T23:00:00+05:30`, status: 'CONFIRMED' }),
    ]);

    // In-app navigation keeps the Undo toast alive.
    await student.locator('a[href="/my-bookings"]:visible').first().click();
    await expect(student.getByText('Badminton Court 1').first()).toBeVisible();
    await expectNoSeriousA11yIssues(student);

    // Undo inside the window cancels the booking.
    await student.locator('a[href="/book"]:visible').last().click();
    await student.getByRole('button', { name: 'Badminton', exact: true }).click();
    await student.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(student.getByText('Booking undone. Your spot is free again.')).toBeVisible();
    await expect(slotButton(student, 'Badminton Court 1')).toContainText('Available');
    expect(await myBookings(student, 'Badminton Court 1')).toEqual([
      expect.objectContaining({ status: 'CANCELLED_BY_USER' }),
    ]);
  });

  // V1 courts are whole courts (capacity 1), so the app hides "Invite friends" (no spot is left
  // to share). Covered by unit tests; blocked here until a court with capacity > 1 exists.
  test.fixme('Invite friends copies a link that opens the same slot for a second student', () => {});

  test('an invite link opens the same slot, highlighted, for a second student', async ({
    page,
  }) => {
    await signInAs(page, people.rohan);
    const sports = (await (await page.request.get('/api/v1/sports')).json()) as {
      id: number;
      name: string;
      venues: { id: number; name: string }[];
    }[];
    const badminton = sports.find((sport) => sport.name === 'Badminton');
    const court = badminton?.venues.find((c) => c.name === 'Badminton Court 1');
    const start = encodeURIComponent(`${serverDay()}T23:00:00+05:30`);

    await page.goto(`/book?sport=${badminton?.id}&venue=${court?.id}&start=${start}`);

    await expect(slotButton(page, 'Badminton Court 1')).toBeFocused();
    await expectNoSeriousA11yIssues(page);
  });

  test('SLOT_FULL: the second student gets "Sorry, that spot just went"', async ({
    browser,
    baseURL,
  }) => {
    const first = await newPerson(browser, baseURL, people.rohan, '/book');
    const second = await newPerson(browser, baseURL, people.kavya, '/book');
    for (const { page } of [first, second]) {
      await page.getByRole('button', { name: 'Table tennis', exact: true }).click();
      await slotButton(page, 'Table tennis Table 1').click();
      await expect(page.getByRole('button', { name: 'Book my spot' })).toBeVisible();
    }

    await first.page.getByRole('button', { name: 'Book my spot' }).click();
    await expect(first.page.getByRole('heading', { name: "You're in!" })).toBeVisible();

    await second.page.getByRole('button', { name: 'Book my spot' }).click();
    await expect(second.page.getByText('Sorry, that spot just went')).toBeVisible();
    await expect(slotButton(second.page, 'Table tennis Table 1')).toContainText('Booked');
    // The server kept the first booking only.
    expect(await myBookings(first.page, 'Table tennis Table 1')).toEqual([
      expect.objectContaining({ status: 'CONFIRMED' }),
    ]);
    expect(await myBookings(second.page, 'Table tennis Table 1')).toEqual([]);
    await expectNoSeriousA11yIssues(second.page);
    await first.context.close();
    await second.context.close();
  });
});
