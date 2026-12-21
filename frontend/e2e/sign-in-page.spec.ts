import type { Locator, Page } from '@playwright/test';
import { expectNoSeriousA11yIssues } from './helpers/a11y';
import { expectNoShortUniversityName } from './helpers/naming';
import { expect, test } from './helpers/test';

/** Google's Identity Services script (the browsers block every other Google request). */
const GSI_SCRIPT = /^https:\/\/accounts\.google\.com\/gsi\/client/;

/**
 * A stand-in for Google's script: it records what the app asks for and draws a plain button where
 * Google would draw its own, so the page can be checked with "the Google button" in place. Nothing
 * signs in through it.
 */
const FAKE_GSI = `
window.google = { accounts: { id: {
  initialize: function (config) { window.__gsi = Object.assign(window.__gsi || {}, { clientId: config.client_id, hostedDomain: config.hosted_domain }); },
  renderButton: function (parent, options) {
    window.__gsi = Object.assign(window.__gsi || {}, { options: options });
    var button = document.createElement('div');
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.style.cssText = 'min-height:44px;min-width:200px;display:flex;align-items:center;justify-content:center;background:#fff;color:#1f1f1f;border:1px solid #747775;border-radius:4px;font:500 14px sans-serif';
    button.textContent = 'Continue with Google';
    parent.appendChild(button);
  },
  prompt: function () {}, cancel: function () {}, disableAutoSelect: function () {},
  storeCredential: function () {}, revoke: function () {}
} } };
`;

interface GsiCall {
  clientId?: string;
  hostedDomain?: string;
  options?: { theme?: string; text?: string; size?: string };
}

/** What the page passed to Google's script (set by FAKE_GSI). */
function gsiCall(page: Page): Promise<GsiCall | undefined> {
  return page.evaluate(() => (globalThis as unknown as { __gsi?: GsiCall }).__gsi);
}

interface PhotoState {
  naturalWidth: number;
  currentSrc: string;
  portraitSrc: string | null;
}

/** The campus photo: decoded, and which file the browser picked. */
function photoState(figure: Locator): Promise<PhotoState> {
  return figure.evaluate((element) => {
    interface El {
      querySelector(s: string): (El & { naturalWidth: number; currentSrc: string }) | null;
      getAttribute(n: string): string | null;
    }
    const root = element as unknown as El;
    const img = root.querySelector('img');
    const source = root.querySelector('source');
    const href = (globalThis as unknown as { location: { href: string } }).location.href;
    const srcset = source?.getAttribute('srcset');
    return {
      naturalWidth: img?.naturalWidth ?? 0,
      currentSrc: img?.currentSrc ?? '',
      portraitSrc: srcset ? new URL(srcset, href).href : null,
    };
  });
}

/**
 * The sign-in page (S01, 21-22 Dec 2026) on a phone and on a desktop: the University Centre photo,
 * Ahmedabad University's official logo (never "AU"), the title, Google's button (white "outline"
 * theme, Ahmedabad University accounts only) and the help footer (Help Desk, Sports Office, the
 * University's sports page, privacy). Signed out, so nothing is reset.
 */
test.describe('sign-in page', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(GSI_SCRIPT, (route) =>
      route.fulfill({ contentType: 'text/javascript', body: FAKE_GSI }),
    );
  });

  test('photo, logo, title, Google button and help footer', async ({ page, isMobile }) => {
    await page.goto('/login');
    await expect(page).toHaveTitle('Sign in · Ahmedabad University Sports Booking');

    // The title and the one line under it.
    await expect(
      page.getByRole('heading', { level: 1, name: /^Book a court\s*on campus\.$/ }),
    ).toBeVisible();
    await expect(page.getByText('Use your official @ahduni.edu.in account.')).toBeVisible();

    // The official logo: one on screen (white on the dark phone page, full colour on desktop).
    const logo = page.getByRole('img', { name: 'Ahmedabad University' }).locator('visible=true');
    await expect(logo).toHaveCount(1);
    await expect
      .poll(() => logo.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByText(/AU Sports/)).toHaveCount(0);

    // The campus photo is decorative, loads, and phones get the portrait crop.
    const figure = page.locator('figure[aria-hidden="true"]').first();
    await expect(figure).toBeVisible();
    await expect.poll(async () => (await photoState(figure)).naturalWidth).toBeGreaterThan(0);
    const photo = await photoState(figure);
    if (isMobile) expect(photo.currentSrc).toBe(photo.portraitSrc);
    else expect(photo.currentSrc).not.toBe(photo.portraitSrc);

    // Google's own button, mounted with the outline theme and only for the University's accounts.
    const google = page.getByRole('button', { name: 'Continue with Google' });
    await expect(google).toBeVisible();
    const call = await gsiCall(page);
    expect(call?.clientId).toBe('e2e-not-a-real-client.apps.googleusercontent.com');
    expect(call?.hostedDomain).toBe('ahduni.edu.in');
    expect(call?.options).toEqual(
      expect.objectContaining({ theme: 'outline', text: 'continue_with', size: 'large' }),
    );
    // The button lines up with the text column: inside the viewport, not cut off.
    const viewport = page.viewportSize()!;
    const box = (await google.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);

    // The help footer: the official help points, then the sports page and privacy.
    const footer = page.locator('footer');
    await expect(footer.getByText('Help Desk', { exact: true })).toBeVisible();
    await expect(footer.getByRole('link', { name: '079 6191 1001' })).toHaveAttribute(
      'href',
      'tel:+917961911001',
    );
    await expect(footer.getByText('Sports Office', { exact: true })).toBeVisible();
    await expect(footer.getByRole('link', { name: 'sports@ahduni.edu.in' })).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    const sportsPage = footer.getByRole('link', { name: 'Sports at Ahmedabad University' });
    await expect(sportsPage).toHaveAttribute('href', /^https:\/\/ahduni\.edu\.in\//);
    await expect(sportsPage).toHaveAttribute('target', '_blank');
    await expect(sportsPage).toHaveAttribute('rel', /noopener/);
    await expect(footer.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');

    // One screen: nothing sideways, and on a phone the button is on the first screen.
    const scroll = await page.evaluate(() => {
      const root = (
        globalThis as unknown as {
          document: { documentElement: { scrollWidth: number; clientWidth: number } };
        }
      ).document.documentElement;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    });
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

    await expectNoShortUniversityName(page);
    await expectNoSeriousA11yIssues(page);
  });

  test('without Google, the page says sign-in could not load instead of showing nothing', async ({
    page,
  }) => {
    // The context blocks Google (helpers/test.ts); undo this file's stand-in for this test.
    await page.unroute(GSI_SCRIPT);
    await page.goto('/login');
    await expect(page.getByText(/Google sign-in couldn't load/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
  });

  test('the footer opens the privacy notice, signed out', async ({ page }) => {
    await page.goto('/login');
    await page.locator('footer').getByRole('link', { name: 'Privacy' }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page).toHaveTitle('Privacy notice · Ahmedabad University Sports Booking');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    // A date, never a version or a draft marker.
    await expect(page.getByText(/^Last updated \d{1,2} [A-Z][a-z]+ \d{4}$/)).toBeVisible();
    await expect(page.getByText(/draft|TO_CONFIRM/i)).toHaveCount(0);
    await expect(page.getByText(/^Version /)).toHaveCount(0);
    await expect(page.getByText('Ahmedabad University · Sports', { exact: true })).toBeVisible();
    // The notice itself: headings and the Sports Office's address as a link.
    await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'sports@ahduni.edu.in' }).first()).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    await expectNoShortUniversityName(page);
    await expectNoSeriousA11yIssues(page);

    // The way back goes to sign-in (signed out).
    await page.getByRole('link', { name: 'Back to Ahmedabad University Sports Booking' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('the terms are for signed-in people: a signed-out visit goes to sign-in', async ({
    page,
  }) => {
    await page.goto('/terms');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { level: 1, name: /^Book a court/ })).toBeVisible();
  });
});
