import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { emailQueueDrained } from './helpers/outbox';
import { expect, test } from './helpers/test';

const CLOSED_REASON = 'The sports office has closed Tennis Court for bookings.';

/**
 * #89: "Permanently retire court" on Courts & spots warns how many bookings it cancels, cancels
 * them, and each affected student gets one email with the closure reason (business-rules Rule 7).
 */
test.describe.serial('super admin retires a court', () => {
  test.beforeAll(() => {
    resetData();
    seedBooking(people.kavya.email, venues.tennis, 'tomorrow-10:00');
    seedBooking(people.rohan.email, venues.tennis, 'tomorrow-11:00');
  });
  test.beforeEach(() => mailpit.clear());

  test('the warning counts the bookings and each student gets one email', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/venues');
    await page
      .getByRole('button', { name: 'Permanently retire court Tennis Tennis Court' })
      .click();

    const sheet = page.getByRole('alertdialog', {
      name: 'Permanently retire Tennis Tennis Court?',
    });
    await expect(
      sheet.getByText(
        'Retiring Tennis Tennis Court cancels 2 bookings (including any game still on) and emails those 2 students.',
      ),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await sheet.getByRole('button', { name: 'Permanently retire court' }).click();
    await expect(page.getByText('Court retired. 2 students will get an email.')).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'Tennis Tennis Court' })).toContainText(
      'Retired',
    );

    for (const [student, time] of [
      [people.kavya, '10:00 AM'],
      [people.rohan, '11:00 AM'],
    ] as const) {
      const email = await mailpit.waitFor({ to: student.email, subjectContains: 'cancelled' });
      expect(email.subject).toMatch(
        new RegExp(`^Your Tennis booking on .* at ${time} was cancelled$`),
      );
      expect(email.text).toContain(`Hi ${student.name.split(' ')[0]},`);
      expect(email.text).toContain(
        'The sports office has closed Tennis Court for bookings, so your booking was cancelled:',
      );
      expect(email.text).toContain(`Reason: “${CLOSED_REASON}”`);
    }
    await emailQueueDrained(page.request);
    for (const student of [people.kavya, people.rohan]) {
      expect(await mailpit.find(student.email)).toHaveLength(1);
    }
    expect(await mailpit.total()).toBe(2);
  });
});
