import type { Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { signInAs } from './helpers/auth';
import { people, resetData } from './helpers/fixtures';
import { expect, newContext, test } from './helpers/test';

/**
 * Privacy notice editing (21 Dec 2026, Super admins only): a Super admin publishes a new version on
 * Privacy notice (`/admin/privacy`) and the public page (`/privacy`, signed out) shows it at once;
 * text is shown as text, never as HTML; a second editor working on an old copy is stopped (409) and
 * keeps their draft; an Admin can neither see nor open the page, nor call its API.
 *
 * The published versions are not emptied by the fixtures' reset, so every run publishes its own
 * text (with a run id) and checks for that, whatever was published before.
 */
test.describe.serial('super admin publishes the privacy notice', () => {
  test.beforeAll(() => resetData());

  // Set when this file loads in the worker: one id for the serial tests of one project's run.
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const heading = `Test notice ${run}`;
  const notice = [
    `## ${heading}`,
    'Questions: write to sports@ahduni.edu.in or call 079 6191 1001.',
    '',
    '- <b>Shown as typed</b> <img src="x" alt="injected image">',
    '- <script>document.title = "hacked"</script>',
  ].join('\n');

  const textarea = (page: Page) => page.getByLabel('The notice');
  const publishButton = (page: Page) =>
    page.getByRole('button', { name: 'Publish new version' }).first();

  async function publish(page: Page) {
    await publishButton(page).click();
    const confirm = page.getByRole('alertdialog', { name: 'Publish the new privacy notice?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Publish new version' }).click();
  }

  test('a Super admin publishes, and the public page shows it signed out', async ({
    page,
    browser,
    baseURL,
    isMobile,
  }) => {
    await signInAs(page, people.superAdmin, '/admin');
    // In the Manage group (desktop) or on the More page (phones), for Super admins.
    if (isMobile) await page.goto('/admin/more');
    await page
      .getByRole('link', { name: /^Privacy notice/ })
      .locator('visible=true')
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/privacy$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    await expect(textarea(page)).not.toHaveValue('');
    // Untouched, Publish is off: the built-in notice becomes the first version only after an edit
    // (publishing it unchanged would ask everyone to agree to what they already read).
    const before = (await (await page.request.get('/api/v1/admin/privacy')).json()) as {
      body: string | null;
    };
    if (before.body === null) {
      await expect(page.getByText(/The built-in notice is showing/)).toBeVisible();
      await expect(publishButton(page)).toBeDisabled();
    } else {
      await expect(page.getByText(/^Version .+, published /)).toBeVisible();
      await expect(publishButton(page)).toBeDisabled();
    }
    await expectNoSeriousA11yIssues(page);

    // The preview follows the text as it is typed.
    await textarea(page).fill(notice);
    const preview = page.getByRole('region', { name: 'What everyone sees' });
    await expect(preview.getByRole('heading', { name: heading })).toBeVisible();
    await expect(preview.getByText('<b>Shown as typed</b>', { exact: false })).toBeVisible();
    await expect(preview.getByRole('img', { name: 'injected image' })).toHaveCount(0);

    await publish(page);
    await expect(
      page.getByText(/^Published version .+\. It shows on the privacy notice now\.$/),
    ).toBeVisible();
    // Published text is the new starting point: nothing to publish again.
    await expect(publishButton(page)).toBeDisabled();

    // Signed out, in another browser: the public page shows it, as text.
    const visitor = await newContext(browser, { baseURL });
    const publicPage = await visitor.newPage();
    await publicPage.goto('/privacy');
    await expect(
      publicPage.getByRole('heading', { level: 1, name: 'Privacy notice' }),
    ).toBeVisible();
    await expect(publicPage.getByRole('heading', { level: 2, name: heading })).toBeVisible();
    await expect(
      publicPage.getByRole('link', { name: 'sports@ahduni.edu.in' }).first(),
    ).toHaveAttribute('href', 'mailto:sports@ahduni.edu.in');
    await expect(publicPage.getByText('<b>Shown as typed</b>', { exact: false })).toBeVisible();
    await expect(publicPage.getByRole('img', { name: 'injected image' })).toHaveCount(0);
    await expect(publicPage.locator('main b, main script')).toHaveCount(0);
    await expect(publicPage).not.toHaveTitle(/hacked/);
    await expect(publicPage.getByText(/^Last updated \d{1,2} [A-Z][a-z]+ \d{4}$/)).toBeVisible();
    await expectNoSeriousA11yIssues(publicPage);
    await visitor.close();
  });

  test('a second editor on an old copy is stopped and keeps their draft', async ({
    page,
    browser,
    baseURL,
  }) => {
    // Two Super admin tabs open the editor on the same version.
    await signInAs(page, people.superAdmin, '/admin/privacy');
    await expect(textarea(page)).toHaveValue(notice);
    const other = await newContext(browser, { baseURL });
    const second = await other.newPage();
    await signInAs(second, people.superAdmin, '/admin/privacy');
    await expect(textarea(second)).toHaveValue(notice);

    // The first publishes a new version.
    await textarea(page).fill(`${notice}\n\nFirst editor's change ${run}.`);
    await publish(page);
    await expect(page.getByText(/^Published version /)).toBeVisible();

    // The second, still on the old version, is refused; their text stays in the editor.
    const draft = `${notice}\n\nSecond editor's change ${run}.`;
    await textarea(second).fill(draft);
    await publish(second);
    await expect(
      second.getByText(/Someone else published a new privacy notice since you opened this page/),
    ).toBeVisible();
    await expect(textarea(second)).toHaveValue(draft);

    // The public page has the first editor's text only.
    const published = (await (await second.request.get('/api/v1/privacy')).json()) as {
      body: string | null;
    };
    expect(published.body).toContain(`First editor's change ${run}.`);
    expect(published.body).not.toContain(`Second editor's change ${run}.`);

    // Reload brings in the new version and keeps the draft, so it can be published on top.
    await second.getByRole('button', { name: 'Reload the notice' }).click();
    await expect(second.getByText(/Someone else published/)).toHaveCount(0);
    await expect(textarea(second)).toHaveValue(draft);
    await expect(publishButton(second)).toBeEnabled();
    await other.close();
  });

  test('an Admin has no Privacy notice page, link or API', async ({ page, isMobile }) => {
    await signInAs(page, people.admin, '/admin/privacy');
    await expect(page.getByText("You don't have access to this page")).toBeVisible();
    await expect(textarea(page)).toHaveCount(0);
    if (isMobile) await page.goto('/admin/more');
    await expect(page.getByRole('link', { name: /^Privacy notice/ })).toHaveCount(0);

    // The API refuses too, whatever the screen shows.
    expect((await page.request.get('/api/v1/admin/privacy')).status()).toBe(403);
    const csrf = (await page.context().cookies()).find((c) => c.name === 'csrf_token')?.value ?? '';
    const origin = new URL(page.url()).origin;
    const post = await page.request.post('/api/v1/admin/privacy', {
      data: { body: '## Not allowed', based_on_version: 'built-in' },
      headers: { Origin: origin, 'X-CSRF-Token': csrf },
    });
    expect(post.status()).toBe(403);
    // The public page is unchanged.
    const published = (await (await page.request.get('/api/v1/privacy')).json()) as {
      body: string | null;
    };
    expect(published.body ?? '').not.toContain('Not allowed');
  });
});
