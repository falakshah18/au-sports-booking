import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people } from './helpers/fixtures';
import { expect, test } from './helpers/test';

// Google's Identity Services script. The browsers block it (helpers/test.ts), but the request
// is still made, so a page that mounts Google's button shows up here.
const GSI_SCRIPT = /^https:\/\/accounts\.google\.com\/gsi\/client/;

/** Every request the page makes for Google's script, from now on. */
function gsiRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (GSI_SCRIPT.test(request.url())) seen.push(request.url());
  });
  return seen;
}

/** Open `path` and wait until its route has rendered (the document title comes from the route). */
async function visit(page: Page, path: string, title: RegExp): Promise<void> {
  await page.goto(path);
  await expect(page).toHaveTitle(title);
  await page.waitForLoadState('load');
}

/** #83: Google's script (and its cookies and tracking) loads on /login and on no other page. */
test.describe('Google sign-in script', () => {
  test('loads on /login', async ({ page }) => {
    const seen = gsiRequests(page);

    await page.goto('/login');

    await expect.poll(() => seen.length).toBeGreaterThan(0);
  });

  test('never loads on student or staff pages', async ({ page }) => {
    const seen = gsiRequests(page);

    await signInAs(page, people.kavya, '/book');
    await expect(page).toHaveTitle(/^Book a court/);
    await visit(page, '/my-bookings', /^My bookings/);
    await visit(page, '/profile', /^Profile/);
    await visit(page, '/terms', /^Terms and conditions/);
    await visit(page, '/privacy', /^How we use your data/);

    await signInAs(page, people.superAdmin, '/admin/today');
    await expect(page).toHaveTitle(/^Today/);
    await visit(page, '/admin', /^Home/);
    await visit(page, '/admin/blocks', /^Block courts/);
    await visit(page, '/admin/verifications', /^ID checks/);

    expect(seen).toEqual([]);
  });
});
