import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expectNoShortUniversityName } from './helpers/naming';
import { bookButton, pickSport, showSlot } from './helpers/slots';
import { expect, test } from './helpers/test';

/**
 * The owner's rule (22 Dec 2026): the University is always "Ahmedabad University", never "AU", in
 * anything people read or hear: page text, tab titles, alt text and accessible names. Every route
 * for every role, as the accessibility scan visits them (a11y.spec.ts), plus the booking sheet.
 * Code names (au-red, au-logo.webp) are not visible text and are not checked.
 */
const SIGNED_OUT = ['/login', '/privacy', '/no-such-page'];

const STUDENTS = [
  { person: people.newStudent, paths: ['/terms'] },
  { person: people.pendingStudent, paths: ['/pending', '/onboarding/photos', '/book', '/terms'] },
  { person: people.rejectedStudent, paths: ['/rejected', '/book', '/terms'] },
  { person: people.expiredStudent, paths: ['/reverify', '/book', '/terms'] },
  { person: people.ananya, paths: ['/book', '/my-bookings', '/profile', '/terms', '/privacy'] },
];

const STAFF_PAGES = [
  '/admin',
  '/admin/today',
  '/admin/verifications',
  '/admin/blocks',
  '/admin/staff',
  '/admin/sports',
  '/admin/settings',
  '/admin/rules',
  '/admin/privacy',
  '/admin/history',
  '/admin/audit',
  '/admin/more',
];

/** The page has drawn: a heading and nothing loading. */
async function ready(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"], .animate-pulse')).toHaveCount(0);
}

test.describe('the University is never "AU"', () => {
  test.beforeAll(() => resetData());

  test('signed out', async ({ page }) => {
    for (const path of SIGNED_OUT) {
      await page.goto(path);
      await ready(page);
      await expectNoShortUniversityName(page);
    }
  });

  for (const { person, paths } of STUDENTS) {
    test(`student ${person.name}`, async ({ page }) => {
      await signInAs(page, person, paths[0]);
      for (const path of paths) {
        await page.goto(path);
        await ready(page);
        await expectNoShortUniversityName(page);
      }
    });
  }

  test('student: the booking sheet', async ({ page }) => {
    await signInAs(page, people.ananya, '/book');
    await ready(page);
    await pickSport(page, 'Badminton');
    await (await showSlot(page, 'Badminton Court 1')).click();
    await expect(bookButton(page, 'Badminton Court 1')).toBeVisible();
    await expectNoShortUniversityName(page);
  });

  for (const staff of [people.superAdmin, people.admin]) {
    test(`staff ${staff.name}`, async ({ page }) => {
      await signInAs(page, staff, '/admin');
      for (const path of STAFF_PAGES) {
        await page.goto(path);
        await ready(page);
        await expectNoShortUniversityName(page);
      }
    });
  }
});
