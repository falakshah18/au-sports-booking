import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import {
  cardAppears,
  cardCoverage,
  cardSource,
  focusInsideCard,
  installCard,
  offerInstall,
} from './support/installCard';
import {
  artefact,
  auditLayout,
  blockingIssues,
  clearLog,
  cspViolations,
  expect,
  openPage,
  PUBLIC_PAGES,
  settle,
  test,
  waitForGoogleButton,
  watchPage,
  type PublicPage,
} from './support/live';

/**
 * Every public page on every device project, each loaded once, in one visit: the first page
 * fetches the app, the next two come from the browser's cache (hashed files are immutable), so a
 * device costs 24 to 28 requests to the site instead of about 100 (measured 25 Dec 2026).
 *
 * Each page: it renders, logs no unexpected console error, breaks no CSP rule, has no sideways
 * scroll, nothing off-screen, cut off or overlapping, tap targets meet WCAG 2.2 (24 px or
 * spacing), no serious or critical axe issue (WCAG 2.0/2.1/2.2 A + AA), and the semantics a screen
 * reader relies on. The sign-in page also: the Google button can be scrolled into view, and the
 * install card never covers it (LB-1), takes no focus by itself, and closes with its X and Escape.
 * Soft assertions, labelled by page, so one report lists every problem. A full-page screenshot,
 * the console log, the layout JSON and the axe JSON are saved per page and project.
 */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('every public page renders cleanly on this device (one visit: layout, console, axe, install card)', async ({
  page,
  browserName,
}, testInfo) => {
  test.setTimeout(240_000);
  const log = await watchPage(page);
  for (const target of PUBLIC_PAGES) {
    await test.step(target.name, async () => {
      clearLog(log);
      await openPage(page, target);
      if (target.name === 'login') {
        await checkInstallCard(page, testInfo, browserName);
        await checkMainAction(page, testInfo);
      }
      const csp = await cspViolations(page);
      const googleButton = target.name === 'login' ? await waitForGoogleButton(page) : 'n/a';
      const report = await auditLayout(page);
      await page.screenshot({ path: artefact(testInfo, `${target.name}.png`), fullPage: true });
      artefact(
        testInfo,
        `${target.name}.console.json`,
        JSON.stringify({ url: page.url(), googleButton, csp, ...log }, null, 2),
      );
      artefact(testInfo, `${target.name}.layout.json`, JSON.stringify(report, null, 2));
      const advisory = report.issues.filter((i) => i.kind === 'target-below-44');
      if (advisory.length) {
        testInfo.annotations.push({
          type: `${target.name}: advisory: targets below 44px`,
          description: advisory.map((i) => i.detail).join(' | '),
        });
      }
      const on = (what: string) => `${target.name}: ${what}`;
      expect.soft(log.errors, on('console errors / page errors')).toEqual([]);
      expect.soft(csp, on('CSP violations')).toEqual([]);
      expect.soft(log.badResponses, on('same-origin 4xx/5xx responses')).toEqual([]);
      expect.soft(log.failedRequests, on('failed requests')).toEqual([]);
      expect.soft(blockingIssues(report), on('layout issues')).toEqual([]);
      if (target.name === 'login') {
        testInfo.annotations.push({ type: 'google-button', description: String(googleButton) });
        expect.soft(googleButton, on('Google sign-in button rendered')).toBe('iframe');
      }
      await checkSemanticsAndAxe(page, testInfo, target);
    });
  }
});

/** axe-core and the semantics a screen reader relies on; the full axe result is saved as JSON. */
async function checkSemanticsAndAxe(page: Page, testInfo: TestInfo, target: PublicPage) {
  const on = (what: string) => `${target.name}: ${what}`;
  expect.soft(await page.getAttribute('html', 'lang'), on('html lang')).toBe('en-IN');
  expect.soft(await page.title(), on('document title')).toMatch(/\S/);
  expect.soft(await page.locator('h1').count(), on('exactly one h1')).toBe(1);
  expect.soft(await page.locator('main, [role="main"]').count(), on('one main landmark')).toBe(1);
  // Pinch zoom must never be disabled (WCAG 1.4.4).
  const viewport = (await page.getAttribute('meta[name="viewport"]', 'content')) ?? '';
  expect
    .soft(viewport, on('viewport allows zoom'))
    .not.toMatch(/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/);
  // Google's sign-in iframe is a third-party frame and is excluded.
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .exclude('iframe[src*="accounts.google.com"]')
    .analyze();
  artefact(
    testInfo,
    `${target.name}.axe.json`,
    JSON.stringify(
      {
        url: results.url,
        violations: results.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
        })),
        incomplete: results.incomplete.map((v) => ({
          id: v.id,
          impact: v.impact,
          count: v.nodes.length,
        })),
        passes: results.passes.length,
      },
      null,
      2,
    ),
  );
  const minor = results.violations.filter((v) => v.impact !== 'serious' && v.impact !== 'critical');
  if (minor.length) {
    testInfo.annotations.push({
      type: on('axe moderate/minor'),
      description: minor.map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`).join(', '),
    });
  }
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect.soft(serious, on('serious/critical axe violations (WCAG 2.2 AA)')).toEqual([]);
}

/** The sign-in action can be scrolled into view and sits inside the viewport. */
async function checkMainAction(page: Page, testInfo: TestInfo) {
  const state = await waitForGoogleButton(page);
  const action =
    state === 'iframe'
      ? page.locator('iframe[src*="accounts.google.com/gsi/button"]').first()
      : page.getByText(/Loading Google sign-in|Sign-in isn't available/).first();
  await action.scrollIntoViewIfNeeded();
  const box = await action.boundingBox();
  const viewport = page.viewportSize()!;
  testInfo.annotations.push({
    type: 'sign-in action',
    description: `${state} ${JSON.stringify(box)}`,
  });
  expect.soft(box, 'login: sign-in action box').not.toBeNull();
  if (box) {
    expect
      .soft(box.x, 'login: sign-in action inside the viewport (left)')
      .toBeGreaterThanOrEqual(0);
    expect
      .soft(box.x + box.width, 'login: sign-in action inside the viewport (right)')
      .toBeLessThanOrEqual(viewport.width + 1);
    expect.soft(box.y, 'login: sign-in action inside the viewport (top)').toBeGreaterThanOrEqual(0);
    expect
      .soft(box.y + box.height, 'login: sign-in action inside the viewport (bottom)')
      .toBeLessThanOrEqual(viewport.height + 1);
    // Google's button is at least 40px tall in "large" size; the app asks for a full-width one.
    expect
      .soft(box.height, 'login: sign-in action height')
      .toBeGreaterThanOrEqual(state === 'iframe' ? 38 : 20);
  }
  await page.screenshot({ path: artefact(testInfo, 'login.viewport.png') });
  // Back to the top, as the page opens, for the layout audit.
  await action.evaluate((el) => {
    for (let box = el.parentElement; box; box = box.parentElement) box.scrollTop = 0;
  });
}

/**
 * The install card on the sign-in page (LB-1). Phones held sideways (`*-landscape` projects) are
 * the screens where it must not show by itself if it would cover the Google button; everywhere
 * else it must show by itself (where the platform has a card at all). Ends with the card closed,
 * so the layout audit and axe that follow see the page as it is after the reader closes it.
 */
async function checkInstallCard(page: Page, testInfo: TestInfo, browserName: string) {
  const project = testInfo.project.name;
  const source = cardSource(browserName, testInfo.project.use.isMobile);
  const facts: Record<string, unknown> = { project, source };
  const save = () => artefact(testInfo, 'login.install-card.json', JSON.stringify(facts, null, 2));
  if (source === 'none') {
    testInfo.annotations.push({
      type: 'install card',
      description: `none by design on ${browserName} desktop (no install API, platform.ts)`,
    });
    save();
    return;
  }
  const card = installCard(page);
  const on = (what: string) => `login: install card: ${what}`;
  if (source === 'install-offer') await offerInstall(page);
  const byItself = await cardAppears(page);
  facts.byItself = byItself;
  const sideways = project.endsWith('-landscape');
  if (!sideways) expect.soft(byItself, on('shows by itself on this screen')).toBe(true);

  if (byItself) {
    await settle(page);
    const coverage = await cardCoverage(page);
    facts.coverage = coverage;
    expect
      .soft(coverage.tapLandsOnCard, on('a tap at the Google button lands on the card'))
      .toBe(false);
    expect
      .soft(coverage.covered, on('scroll positions where it covers the Google button'))
      .toEqual([]);
    expect.soft(await focusInsideCard(page), on('takes focus by itself')).toBe(false);
    // iPhone, iPad: one line of steps (owner requirement); Chrome: one Install button.
    if (source === 'by-itself') {
      await expect
        .soft(card.getByText('Tap Share, then Add to Home Screen.'), on('the steps'))
        .toBeVisible();
    } else {
      await expect
        .soft(card.getByRole('button', { name: 'Install' }), on('the Install button'))
        .toBeVisible();
    }
    const box = await card.boundingBox();
    const viewport = page.viewportSize()!;
    facts.box = box;
    if (box) {
      expect
        .soft(box.y + box.height, on('inside the screen'))
        .toBeLessThanOrEqual(viewport.height + 0.5);
      expect
        .soft(viewport.height - (box.y + box.height), on('at the bottom'))
        .toBeLessThanOrEqual(24.5);
    }
    const axe = await new AxeBuilder({ page }).include('[data-install-card]').analyze();
    const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect
      .soft(
        serious.map((v) => v.id),
        on('serious/critical axe violations'),
      )
      .toEqual([]);
    await page.screenshot({ path: artefact(testInfo, 'login.install-card.png') });
    await card.getByRole('button', { name: 'Close' }).click();
    facts.closedByX = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    expect.soft(facts.closedByX, on('the X closes it')).toBe(true);
  }

  if (source === 'by-itself') {
    // iPhone, iPad: "Install the app" in the footer opens it (with focus); Escape closes it.
    await page.getByRole('button', { name: 'Install the app' }).click();
    const asked = await card.waitFor({ state: 'visible', timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    expect.soft(asked, on('"Install the app" opens it')).toBe(true);
    if (asked) {
      await settle(page);
      expect.soft(await focusInsideCard(page), on('asked for, it takes focus')).toBe(true);
      // Asked for, it may sit over the button; the page keeps room to scroll the button clear.
      const coverage = await cardCoverage(page);
      facts.askedForCoverage = coverage;
      expect
        .soft(coverage.reachable, on('asked for, the Google button can be scrolled clear'))
        .toBe(true);
      if (!byItself) {
        await page.screenshot({ path: artefact(testInfo, 'login.install-card.png') });
        await card.getByRole('button', { name: 'Close' }).click();
        facts.closedByX = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(
          () => true,
          () => false,
        );
        expect.soft(facts.closedByX, on('the X closes it')).toBe(true);
        await page.getByRole('button', { name: 'Install the app' }).click();
        await card.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
      }
      await page.keyboard.press('Escape');
      facts.closedByEscape = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(
        () => true,
        () => false,
      );
      expect.soft(facts.closedByEscape, on('Escape closes it')).toBe(true);
    }
  } else if (byItself) {
    // Chrome: closed for this page view; the next one (a reload, from the browser's cache) asks
    // again, and Escape closes it.
    await openPage(page, PUBLIC_PAGES[0]);
    await offerInstall(page);
    if (await cardAppears(page)) {
      await settle(page);
      await page.keyboard.press('Escape');
      facts.closedByEscape = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(
        () => true,
        () => false,
      );
      expect.soft(facts.closedByEscape, on('Escape closes it')).toBe(true);
    } else {
      expect.soft(false, on('shows again on the next page view')).toBe(true);
    }
  }
  save();
}
