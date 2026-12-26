import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expectNoShortUniversityName } from './helpers/naming';
import { bookButton, pickSport, showSlot } from './helpers/slots';
import { expect, test } from './helpers/test';

/**
 * The owner's rule (22 Dec 2026): the University is always "Ahmedabad University", never "AU", in
 * anything people read or hear: page text, tab titles, alt text and accessible names. Every route
 * for every role, as the accessibility scan visits them (a11y.spec.ts), plus the booking sheet
 * and the names of the files staff download. Code names (au-red, au-logo.webp) are not visible
 * text and are not checked.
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

/**
 * A downloaded file's name, from the button that saves it. Waits until the button is free: the
 * one pressed before is busy (aria-disabled) and the others are off until its file has come.
 */
async function downloadName(page: Page, name: string): Promise<string> {
  const button = page.getByRole('button', { name, exact: true });
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return download.suggestedFilename();
}

/** "au" as a word of a file name ("au-sports-…"), not inside "ahmedabad-university". */
const SHORT_NAME_IN_FILE = /(^|[^a-z])au([^a-z]|$)/i;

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

  // File names are read too (QA 25 Dec 2026, F-04: the usage stats saved "au-sports-usage-stats").
  test('downloaded files name the University in full', async ({ page }) => {
    await signInAs(page, people.superAdmin, '/admin/history');
    await ready(page);
    const names: string[] = [];
    for (const button of [
      'Download spreadsheet',
      'Download Excel',
      'Download stats CSV',
      'Download stats Excel',
    ]) {
      names.push(await downloadName(page, button));
    }
    await page.goto('/admin/audit');
    await ready(page);
    for (const button of ['Download spreadsheet', 'Download Excel']) {
      names.push(await downloadName(page, button));
    }
    expect(names).toHaveLength(6);
    for (const name of names) {
      expect(name).toMatch(
        /^ahmedabad-university-sports-(history|usage-stats|activity)_[a-z0-9_-]+\.(csv|xlsx)$/,
      );
      expect(name, `"AU" in the file name ${name}`).not.toMatch(SHORT_NAME_IN_FILE);
    }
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
