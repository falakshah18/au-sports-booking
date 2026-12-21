import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData, seedFailedEmail } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expectNoShortNameInEmail } from './helpers/naming';
import { emailQueueDrained } from './helpers/outbox';
import { expect, test } from './helpers/test';

/**
 * #90: with a FAILED email in the outbox, the Activity log warns about it; Try again sends it
 * (Mailpit) and the warning is gone once the summary is fetched again.
 */
test.describe.serial('super admin retries a failed email', () => {
  test.beforeAll(() => {
    resetData();
    seedFailedEmail(people.ananya.email);
  });
  test.beforeEach(() => mailpit.clear());

  test('the banner shows, Try again delivers the email and the banner clears', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/audit');
    const banner = page.getByText("1 email couldn't be sent");
    await expect(banner).toBeVisible();

    await page.getByRole('button', { name: 'See emails' }).click();
    const failed = page.getByRole('list', { name: "Emails that couldn't be sent" });
    await expect(failed).toContainText(`ID approved to ${people.ananya.email}`);
    await expect(failed).toContainText("Couldn't reach the mail server");
    await expectNoSeriousA11yIssues(page);
    await failed
      .getByRole('button', {
        name: `Try again sending the ID approved email to ${people.ananya.email}`,
      })
      .click();
    await expect(page.getByText('Trying that email again.')).toBeVisible();
    await expect(banner).toBeHidden();

    const email = await mailpit.waitFor({
      to: people.ananya.email,
      subjectContains: 'You can now book',
    });
    expect(email.subject).toBe('You can now book sports courts at Ahmedabad University');
    expect(email.text).toContain('Hi Ananya,');
    expectNoShortNameInEmail(email);
    await emailQueueDrained(page.request);
    expect(await mailpit.find(people.ananya.email)).toHaveLength(1);
    expect(await mailpit.total()).toBe(1);

    // A fresh load asks the server again: nothing failed, nothing delayed.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Email problems' })).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(page.getByRole('button', { name: 'See emails' })).toHaveCount(0);
  });
});
