import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { showSlot } from './helpers/slots';
import { expect, test } from './helpers/test';

/*
 * Accessibility scan of every route for every role (#92): students in each state (new, pending,
 * rejected, expired, approved) and the two staff roles (Super admin, Admin), with the booking and add-staff sheets
 * open too. Runs once per project, so on a desktop and on phones. axe-core with WCAG 2.0 to 2.2
 * A and AA (plus best-practice heading and landmark rules); serious or critical issues fail.
 * Colour contrast and target size are measured here (jsdom cannot). What axe cannot decide is
 * listed in docs/04-engineering/accessibility-audit.md.
 *
 * The rules gate comes before the photos (ADR-014): a new, rejected or expired student who opens
 * the photos step is sent to /terms, so the photos step is scanned for a waiting student here (who
 * accepted the rules before sending photos) and, after accepting, in student-books-court.
 *
 * Scanned in the journey specs instead: the photos step and /pending after it, the booking
 * confirmation and My bookings with a booking (student-books-court), the Today roster
 * (staff-cancels-booking), the block wizard with its clash check (super-admin-blocks-court).
 */
const STAFF_PAGES = [
  '/admin',
  '/admin/today',
  '/admin/verifications',
  '/admin/blocks',
  '/admin/staff',
  '/admin/sports',
  '/admin/settings',
  '/admin/rules',
  '/admin/history',
  '/admin/audit',
  '/admin/more',
];

const STUDENTS = [
  { state: 'new', person: people.newStudent, paths: ['/terms'] },
  {
    state: 'pending',
    person: people.pendingStudent,
    paths: ['/pending', '/onboarding/photos', '/book', '/terms'],
  },
  { state: 'rejected', person: people.rejectedStudent, paths: ['/rejected', '/book', '/terms'] },
  { state: 'expired', person: people.expiredStudent, paths: ['/reverify', '/book', '/terms'] },
  {
    state: 'approved',
    person: people.ananya,
    paths: ['/book', '/my-bookings', '/profile', '/terms'],
  },
];

const STAFF = [
  { role: 'Super admin', person: people.superAdmin },
  { role: 'Admin', person: people.admin },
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
        await expectNoSeriousA11yIssues(page);
      }
    });
  }

  test('student, approved: the confirm-booking sheet open', async ({ page }) => {
    await signInAs(page, people.ananya, '/book');
    await pageReady(page);
    await page.getByRole('button', { name: 'Badminton', exact: true }).click();
    // The last slot of the day is always still ahead (e2e/clock.ts keeps the stack before noon);
    // on phones its hour opens first.
    await (await showSlot(page, 'Badminton Court 1')).click();
    await expect(page.getByRole('button', { name: 'Book the court' })).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Book the court' })).toBeHidden();
  });

  test('Admin: an ID check open', async ({ page, isMobile }) => {
    await signInAs(page, people.admin, '/admin/verifications');
    await pageReady(page);
    if (isMobile) await page.getByRole('button', { name: 'All students' }).click();
    await page.getByText(people.pendingStudent.name).first().click();
    await expect(page.getByRole('button', { name: /^Approve( ID)?$/ })).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  for (const { role, person } of STAFF) {
    test(`staff, ${role}`, async ({ page }) => {
      await signInAs(page, person, '/admin');
      for (const path of STAFF_PAGES) {
        await page.goto(path);
        await pageReady(page);
        // An Admin opening Sports & courts, Booking rules or Rules & regulations gets "You don't have access": scanned like any page.
        await expectNoSeriousA11yIssues(page);
      }
    });
  }

  test('Super admin: the add-staff sheet open', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/staff');
    await pageReady(page);
    await page.getByRole('button', { name: 'Add staff member' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  });
});
