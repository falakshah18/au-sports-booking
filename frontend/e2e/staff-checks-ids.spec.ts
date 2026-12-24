import type { Locator, Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expectNoShortNameInEmail } from './helpers/naming';
import { asSuperAdmin, expectOnlyEmailTo } from './helpers/outbox';
import { expect, test } from './helpers/test';

const OTHER_MESSAGE = 'Your card photo is cut off at the top. Please send the whole card.';
// The sentence the "Photo is blurry or too dark" quick reason fills in (verificationModel.ts).
const BLURRY_MESSAGE = 'Your photo is blurry or too dark. Please retake it in good light.';
// The same reason once "Let them send new photos" is unticked: no retake in the app, so it asks
// them to come to the sports office instead (`officeMessage` in verificationModel.ts).
const BLURRY_OFFICE_MESSAGE =
  'Your photo is blurry or too dark. Please bring your University ID card to the sports office.';

/**
 * #88: an Admin's ID decisions reach the student's inbox: an approval, a rejection that
 * lets them send new photos, and one that sends them to the sports office (allow_reupload), one
 * email each (templates in backend/app/services/email/templates.py).
 */
test.describe.serial('staff check IDs and the student gets one email', () => {
  test.beforeAll(() => resetData());
  test.beforeEach(() => mailpit.clear());

  /** Opens a waiting student on ID checks. A phone opens on the oldest one: go via the list. */
  async function openStudent(page: Page, person: { name: string }, isMobile: boolean) {
    await signInAs(page, people.admin, '/admin/verifications');
    if (isMobile) await page.getByRole('button', { name: 'All students' }).click();
    await page.getByText(person.name).first().click();
    await expect(page.getByRole('button', { name: /^Approve( ID)?$/ })).toBeVisible();
    await expectIdCardSideBySide(page, person.name);
  }

  /**
   * 22 Dec 2026: both sides of the card, portrait, side by side on phones too (no Front/Back
   * switch), each with a small "Zoom" button that opens the big view.
   */
  async function expectIdCardSideBySide(page: Page, name: string) {
    const front = page
      .getByRole('img', { name: `Front of ${name}'s ID card` })
      .locator('visible=true');
    const back = page
      .getByRole('img', { name: `Back of ${name}'s ID card` })
      .locator('visible=true');
    await expect(front).toHaveCount(1);
    await expect(back).toHaveCount(1);
    for (const photo of [front, back]) {
      await expect.poll(() => naturalWidth(photo)).toBeGreaterThan(0);
    }
    const [f, b] = [await front.boundingBox(), await back.boundingBox()];
    expect(f && b, 'both photos are drawn').toBeTruthy();
    // Side by side: the same row, the back to the right of the front.
    expect(Math.abs(f!.y - b!.y)).toBeLessThan(2);
    expect(b!.x).toBeGreaterThan(f!.x + f!.width - 1);
    await expect(page.getByRole('group', { name: 'Which side' })).toHaveCount(0);

    const zoom = page
      .getByRole('button', { name: new RegExp(`^Zoom\\s*:\\s*Front of ${name}'s ID card$`) })
      .locator('visible=true');
    await zoom.click();
    const big = page.getByRole('dialog', { name: `${name}'s ID card` });
    await expect(big.getByRole('img', { name: `Front of ${name}'s ID card` })).toBeVisible();
    await expect(big.getByRole('group', { name: 'Which side' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(big).toBeHidden();
  }

  /** The image's decoded width (0 while loading or when it failed). */
  function naturalWidth(img: Locator): Promise<number> {
    return img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth);
  }

  /** "Reject…" (the desktop panel and the phone's sticky bar each have one). */
  const rejectButton = (page: Page) =>
    page.getByRole('button', { name: 'Reject…' }).locator('visible=true').first();

  test('Approve: the approval email', async ({ page, isMobile }) => {
    await openStudent(page, people.pendingDev, isMobile);
    await page.getByRole('button', { name: /^Approve( ID)?$/ }).click();
    await expect(page.getByText('Approved. Dev will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingDev.email,
      subjectContains: 'You can now book',
    });
    expect(email.subject).toBe('You can now book sports courts at Ahmedabad University');
    expect(email.text).toContain('Hi Dev,');
    expectNoShortNameInEmail(email);
    expect(email.text).toContain('the sports office has checked your ID card');
    expect(email.text).toMatch(/Your access lasts until .+\. We'll email you before it ends\./);
    await asSuperAdmin((api) => expectOnlyEmailTo(api, people.pendingDev.email));
  });

  test('Reject with a written reason, new photos allowed: the "send again" email', async ({
    page,
    isMobile,
  }) => {
    await openStudent(page, people.pendingIsha, isMobile);
    await rejectButton(page).click();
    const sheet = page.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    // No quick reason: the message is written from scratch (sent as OTHER).
    await sheet.getByLabel('Message for Isha').fill(OTHER_MESSAGE);
    await expect(sheet.getByLabel('Let Isha send new photos')).toBeChecked(); // the default
    await sheet.getByRole('button', { name: 'Reject and tell Isha' }).click();
    await expect(page.getByText('Rejected. Isha will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingIsha.email,
      subjectContains: 'send your ID card photos again',
    });
    expect(email.subject).toBe('Please send your ID card photos again');
    expect(email.text).toContain('Hi Isha,');
    expectNoShortNameInEmail(email);
    expect(email.text).toContain(`Message from the sports office:\n"${OTHER_MESSAGE}"`);
    expect(email.text).toContain('Sending new photos takes about a minute');
    expect(email.text).not.toContain('Please visit the sports office');
    await asSuperAdmin((api) => expectOnlyEmailTo(api, people.pendingIsha.email));
  });

  test('Reject with a set reason, no new photos: the "visit the sports office" email', async ({
    page,
    isMobile,
  }) => {
    await openStudent(page, people.pendingStudent, isMobile);
    await rejectButton(page).click();
    const sheet = page.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    // One tap on a quick reason fills the message (open item 22, 19 Dec 2026).
    await sheet.getByRole('button', { name: 'Photo is blurry or too dark' }).click();
    await expect(sheet.getByLabel('Message for Meera')).toHaveValue(BLURRY_MESSAGE);
    await sheet.getByLabel('Let Meera send new photos').uncheck();
    // An untouched quick reason follows the tick box: "retake it" becomes "bring your card".
    await expect(sheet.getByLabel('Message for Meera')).toHaveValue(BLURRY_OFFICE_MESSAGE);
    await sheet.getByRole('button', { name: 'Reject and tell Meera' }).click();
    await expect(page.getByText('Rejected. Meera will get an email.')).toBeVisible();

    const email = await mailpit.waitFor({
      to: people.pendingStudent.email,
      subjectContains: "couldn't accept your ID card photos",
    });
    expect(email.subject).toBe("The sports office couldn't accept your ID card photos");
    expect(email.text).toContain('Hi Meera,');
    expectNoShortNameInEmail(email);
    expect(email.text).toContain(`Message from the sports office:\n"${BLURRY_OFFICE_MESSAGE}"`);
    expect(email.text).not.toContain(BLURRY_MESSAGE);
    expect(email.text).toContain('Please visit the sports office to sort this out.');
    expect(email.text).not.toContain('Sending new photos takes about a minute');
    await asSuperAdmin((api) => expectOnlyEmailTo(api, people.pendingStudent.email));
  });
});
