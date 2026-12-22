import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expectNoShortUniversityName } from './helpers/naming';
import { expect, test } from './helpers/test';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-12-21" or "2026-12-21.2" (a second publication that day) as "21 December 2026". */
function versionDate(version: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(\.\d+)?$/.exec(version);
  if (!match) return version;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

/**
 * The terms and conditions page (21 Dec 2026): numbered clauses like a university policy, "Last
 * updated <date>" instead of a version, a link to the privacy notice. An approved student reads
 * them without the agree box; a new student gets the box and can't go on without ticking it.
 */
test.describe.serial('terms and conditions', () => {
  test.beforeAll(() => resetData());

  test('an approved student reads the numbered rules, dated, with the privacy link', async ({
    page,
  }) => {
    await signInAs(page, people.ananya, '/terms');
    const terms = (await (await page.request.get('/api/v1/terms')).json()) as {
      version: string;
      rules: string[];
    };
    expect(terms.rules.length).toBeGreaterThan(0);

    await expect(page).toHaveTitle('Terms and conditions · Ahmedabad University Sports Booking');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Terms and conditions' }),
    ).toBeVisible();
    await expect(page.getByText(`Last updated ${versionDate(terms.version)}`)).toBeVisible();
    await expect(page.getByText(/^Version /)).toHaveCount(0);

    // Numbered clauses, one per rule, in order: an <ol>, so "rule 5" means the same to everyone.
    const rules = page.getByRole('list', { name: 'The rules' });
    await expect(rules).toBeVisible();
    expect(await rules.evaluate((el) => (el as unknown as { tagName: string }).tagName)).toBe('OL');
    const items = rules.getByRole('listitem');
    await expect(items).toHaveCount(terms.rules.length);
    for (const [index, rule] of terms.rules.entries()) {
      await expect(items.nth(index)).toContainText(rule);
      await expect(items.nth(index)).toContainText(`${index + 1}.`);
    }

    // Already agreed: no agree box, and the privacy notice is one link away.
    await expect(
      page.getByLabel('I have read and agree to the terms and conditions and the privacy notice.'),
    ).toHaveCount(0);
    await expectNoShortUniversityName(page);
    await expectNoSeriousA11yIssues(page);
    await page.getByRole('link', { name: 'privacy notice' }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  });

  test('a new student must tick the box before going on', async ({ page }) => {
    await signInAs(page, people.newStudent);
    await expect(page).toHaveURL(/\/terms/);
    await expect(
      page.getByRole('heading', { name: 'Agree to the rules to get started' }),
    ).toBeVisible();
    const agree = page.getByRole('button', { name: 'Agree and continue' });
    const box = page.getByLabel(
      'I have read and agree to the terms and conditions and the privacy notice.',
    );
    // The button waits for the tick, and un-ticking takes it away again.
    await expect(box).not.toBeChecked();
    await expect(agree).toBeDisabled();
    await box.check();
    await expect(agree).toBeEnabled();
    await box.uncheck();
    await expect(agree).toBeDisabled();
    // Nothing was recorded.
    const me = (await (await page.request.get('/api/v1/me')).json()) as {
      terms?: { must_accept: boolean };
    };
    expect(me.terms?.must_accept).toBe(true);
    // The photos step cannot be reached around the gate.
    await page.goto('/onboarding/photos');
    await expect(page).toHaveURL(/\/terms/);
    await expectNoSeriousA11yIssues(page);
  });
});
