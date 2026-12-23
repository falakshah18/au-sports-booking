import {
  artefact,
  auditLayout,
  blockingIssues,
  cspViolations,
  expect,
  openPage,
  PUBLIC_PAGES,
  test,
  waitForGoogleButton,
  watchPage,
} from './support/live';

/**
 * Every public page on every device project, from one page load each: it renders, logs no
 * unexpected console error, breaks no CSP rule, has no sideways scroll, nothing off-screen, cut off
 * or overlapping, and tap targets meet WCAG 2.2 (24 px or spacing). A full-page screenshot, the
 * console log and the layout JSON are saved per project for a human to look at. Soft assertions,
 * so one report lists every problem on the page.
 */
for (const target of PUBLIC_PAGES) {
  test(`${target.name}: renders cleanly (console, CSP, requests, layout, tap targets)`, async ({
    page,
  }, testInfo) => {
    const log = await watchPage(page);
    await openPage(page, target);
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
    testInfo.annotations.push({ type: 'google-button', description: String(googleButton) });
    const advisory = report.issues.filter((i) => i.kind === 'target-below-44');
    if (advisory.length) {
      testInfo.annotations.push({
        type: 'advisory: targets below 44px',
        description: advisory.map((i) => i.detail).join(' | '),
      });
    }
    expect.soft(log.errors, 'console errors / page errors').toEqual([]);
    expect.soft(csp, 'CSP violations').toEqual([]);
    expect.soft(log.badResponses, 'same-origin 4xx/5xx responses').toEqual([]);
    expect.soft(log.failedRequests, 'failed requests').toEqual([]);
    expect.soft(blockingIssues(report), 'layout issues').toEqual([]);
    if (target.name === 'login')
      expect.soft(googleButton, 'Google sign-in button rendered').toBe('iframe');
  });
}

test('login: the main action can be scrolled into view and is inside the viewport', async ({
  page,
}, testInfo) => {
  await openPage(page, PUBLIC_PAGES[0]);
  const state = await waitForGoogleButton(page);
  const action =
    state === 'iframe'
      ? page.locator('iframe[src*="accounts.google.com/gsi/button"]').first()
      : page.getByText(/Loading Google sign-in|Sign-in isn't available/).first();
  await action.scrollIntoViewIfNeeded();
  const box = await action.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, 'sign-in action box').not.toBeNull();
  testInfo.annotations.push({
    type: 'google-button',
    description: `${state} ${JSON.stringify(box)}`,
  });
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
  // Google's button is at least 40px tall in "large" size; the app asks for a full-width one.
  expect(box!.height).toBeGreaterThanOrEqual(state === 'iframe' ? 38 : 20);
  await page.screenshot({ path: artefact(testInfo, 'login.viewport.png') });
});
