import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues, knownUntilAudit } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expect, test } from './helpers/test';

/*
 * Accessibility scan of every route for every role (#92): students in each state (new, pending,
 * rejected, expired, approved) and the three staff roles, with the booking and add-staff sheets
 * open too. Runs once per project, so on a desktop and on phones. axe-core with WCAG 2.0 to 2.2
 * A and AA (plus best-practice heading and landmark rules); serious or critical issues fail.
 * Colour contrast and target size are measured here (jsdom cannot). What axe cannot decide is
 * listed in docs/04-engineering/accessibility-audit.md.
 *
 * The photos step needs step 1 saved first: student-books-court.spec.ts scans it.
 */
// The visible text of a slot, the Today cells and the phone tab bar is now at the start of their
// names (#92), but this spec could not be run before it was written (see the audit doc), so the
// rules `knownUntilAudit` lists stay off on those pages: drop them once a run is green.
const SKIP_ON_STUDENT_PAGES = knownUntilAudit.bookGrid;
const SKIP_ON_STAFF_PAGES = knownUntilAudit.todayBoard;

const STAFF_PAGES = [
  '/admin',
  '/admin/today',
  '/admin/verifications',
  '/admin/blocks',
  '/admin/venues',
  '/admin/programs',
  '/admin/staff',
  '/admin/settings',
  '/admin/rules',
  '/admin/history',
  '/admin/audit',
  '/admin/more',
  '/admin/help',
];

const STUDENTS = [
  { state: 'new', person: people.newStudent, paths: ['/onboarding/details'] },
  { state: 'pending', person: people.pendingStudent, paths: ['/pending'] },
  { state: 'rejected', person: people.rejectedStudent, paths: ['/rejected'] },
  { state: 'expired', person: people.expiredStudent, paths: ['/reverify'] },
  { state: 'approved', person: people.ananya, paths: ['/book', '/my-bookings', '/profile'] },
];

const STAFF = [
  { role: 'Super admin', person: people.superAdmin },
  { role: 'Reception admin', person: people.reception },
  { role: 'View only', person: people.viewOnly },
];

/** The page has drawn: its heading is in `<main>` and nothing is loading. */
async function pageReady(page: Page): Promise<void> {
  await expect(page.locator('#main h1').first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"], .animate-pulse')).toHaveCount(0);
}

test.describe('axe: every route for every role', () => {
  test.beforeAll(() => resetData());

  test('signed out: /login, /privacy and a page that does not exist', async ({ page }) => {
    for (const path of ['/login', '/privacy', '/no-such-page']) {
      await page.goto(path);
      await pageReady(page);
      await expectNoSeriousA11yIssues(page);
    }
  });

  for (const { state, person, paths } of STUDENTS) {
    test(`student, ${state}`, async ({ page }) => {
      await signInAs(page, person, paths[0]);
      for (const path of paths) {
        await page.goto(path);
        await pageReady(page);
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        await expectNoSeriousA11yIssues(page, SKIP_ON_STUDENT_PAGES);
      }
    });
  }

  test('student, approved: the confirm-booking sheet open', async ({ page }) => {
    await signInAs(page, people.ananya, '/book');
    await pageReady(page);
    await page.getByRole('button', { name: 'Badminton', exact: true }).click();
    await page
      .getByRole('button', { name: /, \d+ left, / })
      .first()
      .click();
    await expect(page.getByRole('button', { name: 'Book my spot' })).toBeVisible();
    await expectNoSeriousA11yIssues(page, SKIP_ON_STUDENT_PAGES);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Book my spot' })).toBeHidden();
  });

  for (const { role, person } of STAFF) {
    test(`staff, ${role}`, async ({ page }) => {
      await signInAs(page, person, '/admin');
      for (const path of STAFF_PAGES) {
        await page.goto(path);
        await pageReady(page);
        // A role without the permission gets "You don't have access": scanned like any page.
        await expectNoSeriousA11yIssues(page, SKIP_ON_STAFF_PAGES);
      }
    });
  }

  test('Super admin: the add-staff sheet open', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/staff');
    await pageReady(page);
    await page.getByRole('button', { name: 'Add staff member' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectNoSeriousA11yIssues(page, SKIP_ON_STAFF_PAGES);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  });
});
