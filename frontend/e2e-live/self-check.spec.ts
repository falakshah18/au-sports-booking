import type { Page } from '@playwright/test';
import { focusedStop, GOOGLE_DRAWS_IT, tabStops } from './support/focus';
import { cardCoverage, closeInstallCardIfItShows, installCard } from './support/installCard';
import { expect, test } from './support/live';

/**
 * The live suite's own helpers, checked against small local pages: no request leaves the machine
 * (every request is answered here or aborted), so this project runs offline and never touches the
 * site under test. Run it on its own with `--project=self-check`.
 */
const HOST = 'https://live-self-check.test';

async function serve(page: Page, body: string, script = '') {
  await page.context().route('**/*', (route) => {
    const url = route.request().url();
    if (url === `${HOST}/`) {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>self-check</title>
<style>
  body { margin: 0; font: 16px/1.4 sans-serif; }
  .own:focus-visible { outline: 2px solid #1a73e8; outline-offset: 2px; }
</style></head><body>${body}<script>${script}</script></body></html>`,
      });
    }
    return route.abort('blockedbyclient');
  });
  await page.goto(`${HOST}/`);
}

test.describe('service workers are refused, not half-blocked', () => {
  test('register() rejects, so the app warns and carries on: no page error', async ({ page }) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'warning') warnings.push(message.text());
    });
    // The app's own pattern (src/pwa/registerServiceWorker.ts): await register(), then read it.
    await serve(
      page,
      '<main><h1>App</h1></main>',
      `(async () => {
        let registration;
        try { registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); }
        catch (error) { console.warn('[pwa] Could not register the service worker', String(error)); return; }
        console.log(registration.installing ?? registration.waiting ?? registration.active);
      })();`,
    );
    await expect.poll(() => warnings.join(' | ')).toMatch(/Could not register the service worker/);
    expect(errors).toEqual([]);
  });
});

test.describe('keyboard focus check (a11y.spec.ts)', () => {
  // Firefox without FedCM: Google lays a transparent div#gsi_*-overlay (Tab stop, no outline of its
  // own) over its button's iframe, and the iframe draws the ring (T1, live run 25 Dec 2026).
  const page = `<main>
    <a class="own" href="#a">Help Desk</a>
    <div style="position: relative; width: 300px; height: 44px">
      <iframe id="gsi_1_2" tabindex="-1" title="Sign in with Google Button"
        src="https://accounts.google.com/gsi/button?self-check" style="border: 0; width: 300px; height: 44px"></iframe>
      <div id="gsi_1_2-overlay" role="button" tabindex="0" aria-label="Sign in with Google. Opens in new tab"
        style="position: absolute; inset: 0; outline: none"></div>
    </div>
    <a class="own" href="#b">Privacy</a>
    <button id="plain" style="outline: none; box-shadow: none">No ring</button>
    <iframe id="other" title="Not Google" srcdoc="<p>x</p>" style="outline: none; border: 0"></iframe>
  </main>`;

  test("Google's overlay (Firefox without FedCM) is Google's to draw, not counted against the app", async ({
    page: tab,
  }) => {
    await serve(tab, page);
    const stops = await tabStops(tab);
    const overlay = stops.find((s) => s.name.startsWith('div "Sign in with Google'));
    expect(overlay, JSON.stringify(stops)).toBeDefined();
    expect(overlay!.indicator).toBe(GOOGLE_DRAWS_IT);
  });

  test("every element of the app's own is still held to the rule", async ({ page: tab }) => {
    await serve(tab, page);
    const stops = await tabStops(tab);
    expect(stops.find((s) => s.name === 'a "Help Desk"')?.indicator).toMatch(/^outline 2px/);
    expect(stops.find((s) => s.name === 'button "No ring"')?.indicator).toBe('NONE');
  });

  test("an iframe that is not Google's gets no pass", async ({ page: tab }) => {
    await serve(tab, page);
    await tab.locator('#other').focus();
    expect((await tab.evaluate(focusedStop))?.indicator).toBe('NONE');
  });
});

/** A sign-in page in a full-height scroll box: the button at y 262-306, the card fixed below. */
function signInPage(cardHeight: number) {
  return `<div id="scroller" style="height: 100dvh; overflow-y: auto">
    <main style="padding-top: 262px">
      <iframe src="https://accounts.google.com/gsi/button?self-check" title="Sign in with Google Button"
        style="display: block; margin: 0 157px; width: 420px; height: 44px; border: 0"></iframe>
      <p style="height: 600px">Footer</p>
    </main>
  </div>
  <div data-install-card role="dialog" aria-modal="false" aria-label="Install the app"
    style="position: fixed; left: 159px; width: 416px; bottom: 12px; height: ${cardHeight}px; background: #fff">
    <button>Close</button>
  </div>`;
}

test.describe('install card against the Google button (LB-1)', () => {
  test.use({ viewport: { width: 734, height: 343 } });

  test('the card over the button, as on the live site on 25 Dec, is caught', async ({ page }) => {
    await serve(page, signInPage(94));
    const coverage = await cardCoverage(page);
    expect(coverage.action).toBe('google-iframe');
    expect(coverage.tapLandsOnCard).toBe(true);
    // The card at y 237-331 (343 - 12 - 94), the button at 262-306: 416 x 44 px, as measured live.
    expect(coverage.covered[0]).toEqual({ scrollTop: 0, area: 416 * 44 });
    // The page could still be scrolled so the button ends above it (the reserved room).
    expect(coverage.reachable).toBe(true);
    // The page's scroll position is left as it was.
    expect(await page.locator('#scroller').evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('a card that fits below the button is clear at every scroll position', async ({ page }) => {
    await serve(page, signInPage(20));
    const coverage = await cardCoverage(page);
    expect(coverage.tapLandsOnCard).toBe(false);
    expect(coverage.covered).toEqual([]);
    expect(coverage.maxScroll).toBeGreaterThan(0);
  });
});

test.describe('closing the card before tapping the footer (T2)', () => {
  // The card slides up over the footer half a second after the page opens (4 s on the site).
  const page = `<main style="height: 300px"></main>
    <footer style="position: fixed; bottom: 20px; left: 20px"><a href="#privacy">Privacy</a></footer>
    <div id="card"></div>`;
  const script = `setTimeout(() => {
    document.getElementById('card').outerHTML =
      '<div role="dialog" aria-modal="false" aria-label="Install the app" style="position: fixed; inset: auto 0 0 0; height: 120px; background: #fff">' +
      '<button onclick="this.parentElement.remove()">Close</button></div>';
  }, 500);`;

  test('the hazard: with the card up, a tap on Privacy lands on the card', async ({
    page: tab,
  }) => {
    await serve(tab, page, script);
    await expect(installCard(tab)).toBeVisible();
    await expect(
      tab.getByRole('link', { name: 'Privacy' }).click({ timeout: 1_500 }),
    ).rejects.toThrow();
  });

  test('on a project where it shows by itself, it is waited for and closed first', async ({
    page: tab,
  }) => {
    await serve(tab, page, script);
    expect(
      await closeInstallCardIfItShows(tab, { browserName: 'webkit', isMobile: true }, 500),
    ).toBe('closed');
    await tab.getByRole('link', { name: 'Privacy' }).click({ timeout: 5_000 });
    await expect(tab).toHaveURL(/#privacy$/);
  });

  test('a card whose code comes late (8 s: well past the delay and 4 s) is still waited for and closed', async ({
    page: tab,
  }) => {
    await serve(tab, page, script.replace('}, 500);', '}, 8000);'));
    expect(
      await closeInstallCardIfItShows(tab, { browserName: 'webkit', isMobile: true }, 500),
    ).toBe('closed');
    await tab.getByRole('link', { name: 'Privacy' }).click({ timeout: 5_000 });
    await expect(tab).toHaveURL(/#privacy$/);
  });

  test('a card that was put on the page and stepped aside (a phone on its side): no long wait', async ({
    page: tab,
  }) => {
    // What the app's card does there: it sets the room it needs on <html>, finds it would cover
    // the sign-in button, and goes before it is painted.
    await serve(
      tab,
      '<main><a href="#privacy">Privacy</a></main>',
      `setTimeout(() => {
        document.documentElement.style.setProperty('--install-card-space', '118px');
        document.documentElement.style.removeProperty('--install-card-space');
      }, 300);`,
    );
    const started = Date.now();
    expect(
      await closeInstallCardIfItShows(tab, { browserName: 'webkit', isMobile: true }, 300),
    ).toBe('none');
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  test('where it never shows by itself, nothing is waited for', async ({ page: tab }) => {
    await serve(tab, page, script);
    const started = Date.now();
    expect(await closeInstallCardIfItShows(tab, { browserName: 'firefox' })).toBe('none');
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test('where it could but does not show (a phone on its side), the wait just runs out', async ({
    page: tab,
  }) => {
    await serve(tab, '<main><a href="#privacy">Privacy</a></main>');
    expect(
      await closeInstallCardIfItShows(tab, { browserName: 'webkit', isMobile: true }, 200, 300),
    ).toBe('none');
  });
});
