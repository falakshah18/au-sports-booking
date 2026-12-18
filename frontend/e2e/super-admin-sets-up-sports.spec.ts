import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expect, test } from './helpers/test';

/**
 * Journey: a Super admin adds a sport and says how many courts it has (decision of 18 Dec 2026,
 * ADR-014); an Admin can neither see nor open the page. The cancellation side (warning, one email
 * per student) is covered by the API and page tests.
 */
test.describe.serial('super admin sets up sports and courts', () => {
  test.beforeAll(() => resetData());

  test('adds a sport with two courts, and it is listed with its courts', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/sports');
    await expect(page.getByRole('heading', { name: 'Sports & courts' })).toBeVisible();
    await page.getByRole('button', { name: 'Add a sport' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Add a sport' });
    await sheet.getByLabel('Sport name').fill('Squash');
    // The stepper starts at 4 courts.
    await sheet.getByRole('button', { name: 'Decrease Number of courts' }).click();
    await sheet.getByRole('button', { name: 'Decrease Number of courts' }).click();
    await expectNoSeriousA11yIssues(page);
    await sheet.getByRole('button', { name: 'Add sport' }).click();
    await expect(page.getByRole('heading', { name: 'Squash', level: 2 })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Courts for Squash' })).toContainText('2');
    await expectNoSeriousA11yIssues(page);
  });

  test('an Admin has no Sports & courts and cannot open it', async ({ page }) => {
    await signInAs(page, people.admin, '/admin/sports');
    await expect(page.getByText("You don't have access")).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sports & courts' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Sports & courts' })).toHaveCount(0);
  });
});
