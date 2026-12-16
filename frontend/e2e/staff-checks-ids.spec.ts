import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { asSuperAdmin, emailQueueDrained } from './helpers/outbox';
import { expect, test } from './helpers/test';

const OTHER_MESSAGE = 'Your card photo is cut off at the top. Please send the whole card.';
// The sentence the "Photo is blurry or too dark" reason sends (verificationModel.ts).
const BLURRY_MESSAGE = 'Your photo is blurry or too dark. Please retake it in good light.';

/**
 * #88: a Reception admin's ID decisions reach the student's inbox: an approval, a rejection that
 * lets them send new photos, and one that sends them to the sports office (allow_reupload), one
 * email each (templates in backend/app/services/email/templates.py).
 */
test.describe.serial('staff check IDs and the student gets one email', () => {
  test.beforeAll(() => resetData());
  test.beforeEach(() => mailpit.clear());

  /** Opens a waiting student on ID checks. A phone opens on the oldest one: go via the list. */
  async function openStudent(page: Page, person: { name: string }, isMobile: boolean) {
    await signInAs(page, people.reception, '/admin/verifications');
    if (isMobile) await page.getByRole('button', { name: 'All students' }).click();
    await page.getByText(person.name).first().click();
    await expect(page.getByRole('button', { name: /^Approve( ID)?$/ })).toBeVisible();
  }

  /** "Reject…" (the desktop panel and the phone's sticky bar each have one). */
  const rejectButton = (page: Page) =>
    page.getByRole('button', { name: 'Reject…' }).locator('visible=true').first();

  /** Waits for the queue to send everything, then: exactly one email, and it was to `to`. */
  async function expectOnlyEmailTo(to: string) {
    await asSuperAdmin(emailQueueDrained);
    expect(await mailpit.find(to)).toHaveLength(1);
    expect(await mailpit.total()).toBe(1);
  }

  test('Approve: the approval email', async ({ page, isMobile }) => {
    await openStudent(page, people.pendingDev, isMobile);
    await page.getByRole('button', { name: /^Approve( ID)?$/ }).click();
    await expect(page.getByText('Approved. Dev will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingDev.email,
      subjectContains: 'You can now book',
    });
    expect(email.subject).toBe('You can now book AU sports courts');
    expect(email.text).toContain('Hi Dev,');
    expect(email.text).toContain('the sports office has checked your ID card');
    expect(email.text).toMatch(/Your access lasts until .+\. We'll email you before it ends\./);
    await expectOnlyEmailTo(people.pendingDev.email);
  });

  test('Reject with a written reason, new photos allowed: the "send again" email', async ({
    page,
    isMobile,
  }) => {
    await openStudent(page, people.pendingIsha, isMobile);
    await rejectButton(page).click();
    const sheet = page.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await sheet.getByRole('radio', { name: 'Other — write a short message' }).check();
    await sheet.getByLabel('Message for Isha').fill(OTHER_MESSAGE);
    await expect(sheet.getByLabel('Let Isha send new photos')).toBeChecked(); // the default
    await sheet.getByRole('button', { name: 'Reject and tell Isha' }).click();
    await expect(page.getByText('Rejected. Isha will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingIsha.email,
      subjectContains: 'send your AU ID photos again',
    });
    expect(email.subject).toBe('Please send your AU ID photos again');
    expect(email.text).toContain('Hi Isha,');
    expect(email.text).toContain(`Message from the sports office:\n"${OTHER_MESSAGE}"`);
    expect(email.text).toContain('Sending new photos takes about a minute');
    expect(email.text).not.toContain('Please visit the sports office');
    await expectOnlyEmailTo(people.pendingIsha.email);
  });

  test('Reject with a set reason, no new photos: the "visit the sports office" email', async ({
    page,
    isMobile,
  }) => {
    await openStudent(page, people.pendingStudent, isMobile);
    await rejectButton(page).click();
    const sheet = page.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await sheet.getByRole('radio', { name: 'Photo is blurry or too dark' }).check();
    await sheet.getByLabel('Let Meera send new photos').uncheck();
    await sheet.getByRole('button', { name: 'Reject and tell Meera' }).click();
    await expect(page.getByText('Rejected. Meera will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingStudent.email,
      subjectContains: "couldn't accept your AU ID photos",
    });
    expect(email.subject).toBe("The sports office couldn't accept your AU ID photos");
    expect(email.text).toContain('Hi Meera,');
    expect(email.text).toContain(`Message from the sports office:\n"${BLURRY_MESSAGE}"`);
    expect(email.text).toContain('Please visit the sports office to sort this out.');
    expect(email.text).not.toContain('Sending new photos takes about a minute');
    await expectOnlyEmailTo(people.pendingStudent.email);
  });
});
