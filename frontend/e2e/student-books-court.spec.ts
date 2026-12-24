import path from 'node:path';
import type { Browser, BrowserContext, Page, Route } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { myBookings } from './helpers/api';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import {
  bookButton,
  confirmSheet,
  fillCompanions,
  pickSport,
  showSlot,
  slotButton,
} from './helpers/slots';
import { expect, newContext, serverDay, test } from './helpers/test';

const fixtures = path.resolve(process.cwd(), 'e2e/fixtures');

/**
 * Journey 1: a new student accepts the rules, sends ID photos, is approved, books a court and
 * loses a race.
 */
test.describe.serial('student books a court', () => {
  test.beforeAll(() => resetData());
  test.beforeEach(() => mailpit.clear());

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

  test('a new student accepts the rules, sends photos, is approved and /pending turns into /book', async ({
    page,
    browser,
    baseURL,
  }) => {
    // First sign-in: the rules come first, before the ID photos (ADR-014, 18 Dec 2026).
    await signInAs(page, people.newStudent);
    await expect(page).toHaveURL(/\/terms/);
    await expectNoSeriousA11yIssues(page);
    await page
      .getByLabel('I have read and agree to the terms and conditions and the privacy notice.')
      .check();
    await page.getByRole('button', { name: 'Agree and continue' }).click();
    await expect(page).toHaveURL(/\/onboarding\/photos/);
    // 21 Dec 2026: two portrait, card-shaped slots side by side, each naming its side.
    await expect(
      page.getByRole('heading', { name: 'Your Ahmedabad University ID card', level: 1 }),
    ).toBeVisible();
    const addFront = page.getByRole('button', { name: 'Add front side of your ID card' });
    const addBack = page.getByRole('button', { name: 'Add back side of your ID card' });
    await expect(addFront).toBeVisible();
    await expect(addBack).toBeVisible();
    const [front, back] = [await addFront.boundingBox(), await addBack.boundingBox()];
    expect(front && back && front.height > front.width && Math.abs(front.y - back.y) < 2).toBe(
      true,
    );
    await page
      .getByLabel('Front photo of your ID card')
      .setInputFiles(path.join(fixtures, 'id-front.jpg'));
    await page
      .getByLabel('Back photo of your ID card')
      .setInputFiles(path.join(fixtures, 'id-back.jpg'));
    await expect(page.getByText('Added', { exact: true })).toHaveCount(2);
    await page
      .getByLabel(
        /the Sports Office may keep these photos to verify that I am a current member of Ahmedabad University/,
      )
      .check();
    await expectNoSeriousA11yIssues(page);
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await expect(page).toHaveURL(/\/pending/);
    // The formal notice (Notice.tsx): the Sports Office named over the title, then label rows.
    const notice = page.getByRole('article');
    await expect(notice.getByText('Ahmedabad University · Sports Office')).toBeVisible();
    await expect(
      notice.getByRole('heading', { name: "We're checking your ID", level: 1 }),
    ).toBeVisible();
    await expect(notice.getByText(people.newStudent.email)).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    // An Admin approves on ID checks.
    const { page: staff, context } = await newPerson(
      browser,
      baseURL,
      people.admin,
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

    // No reload: the pending page polls and moves on. The rules were accepted before the photos,
    // so nothing is asked after the approval: straight to booking (ADR-014).
    await expect(page).toHaveURL(/\/book/, { timeout: 30_000 });
  });

  test('books Badminton Court 1, sees it in My bookings and undoes', async ({ page: student }) => {
    await signInAs(student, people.newStudent, '/book');
    await pickSport(student, 'Badminton');
    await expectNoSeriousA11yIssues(student);

    await (await showSlot(student, 'Badminton Court 1')).click();
    // The confirm sheet: one button that names the court and the time.
    const sheet = confirmSheet(student);
    await expect(sheet.getByText('Check and confirm')).toBeVisible();
    await expect(sheet.getByText('Bring your Ahmedabad University ID card.')).toBeVisible();
    await fillCompanions(student, 2);
    await bookButton(student, 'Badminton Court 1').click();
    await expect(student.getByRole('heading', { name: "You're in!" })).toBeVisible();
    // "You're in!": Invite friends first, then Add to calendar and Done side by side.
    await expect(student.getByRole('button', { name: 'Invite friends' })).toBeVisible();
    await expect(student.getByRole('button', { name: 'Add to calendar' })).toBeVisible();
    await expectNoSeriousA11yIssues(student);

    await student.getByRole('button', { name: 'Done' }).click();
    await expect(await showSlot(student, 'Badminton Court 1')).toContainText('Yours');
    expect(await myBookings(student, 'Badminton Court 1')).toEqual([
      expect.objectContaining({ start_time: `${serverDay()}T23:00:00+05:30`, status: 'CONFIRMED' }),
    ]);

    // In-app navigation keeps the Undo toast alive.
    await student.locator('a[href="/my-bookings"]:visible').first().click();
    await expect(student.getByText('Badminton Court 1').first()).toBeVisible();
    await expectNoSeriousA11yIssues(student);

    // Undo inside the window cancels the booking.
    await student.locator('a[href="/book"]:visible').last().click();
    await pickSport(student, 'Badminton');
    await student.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(student.getByText('Booking undone. The court is available again.')).toBeVisible();
    // On a phone the toast sits over the bottom of the board; close it first.
    await student.getByRole('button', { name: 'Dismiss message' }).click();
    await expect(await showSlot(student, 'Badminton Court 1')).toContainText('Avl');
    expect(await myBookings(student, 'Badminton Court 1')).toEqual([
      expect.objectContaining({ status: 'CANCELLED_BY_USER' }),
    ]);
  });

  // "Invite friends" shares a card and a message ending in `/invite?venue=&start=` (ADR-018): the
  // API answers it with a link preview whose meta refresh sends people on to
  // `/book?sport=&venue=&start=`. Older links went straight to /book. Both open the same slot,
  // highlighted and focused, for a second student, and never book anything.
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

    await page.goto(`/invite?venue=${court?.id}&start=${start}`);
    await expect(page).toHaveURL(new RegExp(`/book\\?sport=${badminton?.id}&`));
    await expect(slotButton(page, 'Badminton Court 1')).toBeFocused();
    await expectNoSeriousA11yIssues(page);

    // A link made before the preview page.
    await page.goto(`/book?sport=${badminton?.id}&venue=${court?.id}&start=${start}`);
    await expect(slotButton(page, 'Badminton Court 1')).toBeFocused();
    await expectNoSeriousA11yIssues(page);
    expect(await myBookings(page, 'Badminton Court 1')).toEqual([]);
  });

  test('SLOT_FULL: the second student gets "Sorry, someone just booked that court."', async ({
    browser,
    baseURL,
  }) => {
    // Two signed-in browsers plus an axe scan: 1.4 min alone on mobile WebKit here, close to the
    // 90 s limit, so it gets the slow allowance like the staff scans in a11y.spec.ts.
    test.slow();
    const first = await newPerson(browser, baseURL, people.rohan, '/book');
    const second = await newPerson(browser, baseURL, people.kavya, '/book');
    for (const { page } of [first, second]) {
      await pickSport(page, 'Table tennis');
      await (await showSlot(page, 'Table tennis Table 1')).click();
      await fillCompanions(page, 1);
      await expect(bookButton(page, 'Table tennis Table 1')).toBeVisible();
    }

    // Hold the second student's grid polls (every 15 s) until their own POST has answered: a poll
    // that sees the court taken closes the open sheet with the same words, and this test is about
    // the server's 409 SLOT_FULL, not the poll.
    const held: Route[] = [];
    await second.page.route('**/api/v1/slots?**', (route) => {
      held.push(route);
    });

    await bookButton(first.page).click();
    await expect(first.page.getByRole('heading', { name: "You're in!" })).toBeVisible();

    const refused = second.page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/bookings') && response.request().method() === 'POST',
    );
    await bookButton(second.page).click();
    const response = await refused;
    expect(response.status()).toBe(409);
    expect(((await response.json()) as { error_code?: string }).error_code).toBe('SLOT_FULL');
    // The 409 refetches the grid before the sheet closes: let the held requests through. (One
    // cancelled by that refetch may already be gone.)
    await second.page.unroute('**/api/v1/slots?**');
    await Promise.all(held.map((route) => route.continue().catch(() => undefined)));
    await expect(second.page.getByText('Sorry, someone just booked that court.')).toBeVisible();
    await expect(await showSlot(second.page, 'Table tennis Table 1')).toContainText('Booked');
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
