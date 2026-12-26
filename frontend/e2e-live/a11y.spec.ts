import { expect, openPage, PUBLIC_PAGES, test } from './support/live';
import { GOOGLE_DRAWS_IT, tabStops } from './support/focus';

/**
 * Keyboard: every Tab stop on the sign-in page shows a visible focus indicator. axe-core (WCAG 2.2
 * A + AA) and the page semantics run in pages.spec.ts, on every device, from the same page load as
 * the layout checks (one load per page and device keeps the suite's requests down).
 */
test('keyboard: every tab stop on the sign-in page shows a visible focus indicator', async ({
  page,
  browserName,
}) => {
  // WebKit skips links on Tab unless the Safari "Press Tab to highlight each item" setting is on.
  test.skip(browserName === 'webkit', 'WebKit Tab order skips links by default (Safari setting)');
  test.skip(
    Boolean(page.viewportSize() && page.viewportSize()!.width < 768),
    'phones have no Tab key',
  );
  await openPage(page, PUBLIC_PAGES[0]);
  const stops = await tabStops(page);
  // Google's button draws its own ring (inside its iframe, or around its overlay in Firefox, T1);
  // every stop of the app's own is held to the rule, and there must be some.
  const own = stops.filter((s) => s.indicator !== GOOGLE_DRAWS_IT);
  expect(stops.length, 'tab stops found').toBeGreaterThan(2);
  expect(own.length, "tab stops of the app's own").toBeGreaterThan(2);
  expect(own.filter((s) => s.indicator === 'NONE')).toEqual([]);
});
