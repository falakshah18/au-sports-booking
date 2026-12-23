import AxeBuilder from '@axe-core/playwright';
import { artefact, expect, openPage, PUBLIC_PAGES, test } from './support/live';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * axe-core (WCAG 2.0/2.1/2.2 A + AA) on every public page and device: no serious or critical
 * violation. The full axe result (incl. moderate/minor and "incomplete" items a human must check)
 * is saved as JSON. Google's sign-in iframe is a third-party frame and is excluded.
 */
for (const target of PUBLIC_PAGES) {
  test(`axe + semantics: ${target.name} (no serious/critical WCAG 2.2 AA; lang, title, one h1, main, zoomable)`, async ({
    page,
  }, testInfo) => {
    await openPage(page, target);
    // Semantics a screen reader relies on, from the same page load.
    expect.soft(await page.getAttribute('html', 'lang'), 'html lang').toBe('en-IN');
    expect.soft(await page.title(), 'document title').toMatch(/\S/);
    expect.soft(await page.locator('h1').count(), 'exactly one h1').toBe(1);
    expect.soft(await page.locator('main, [role="main"]').count(), 'one main landmark').toBe(1);
    // Pinch zoom must never be disabled (WCAG 1.4.4).
    const viewport = (await page.getAttribute('meta[name="viewport"]', 'content')) ?? '';
    expect
      .soft(viewport, 'viewport allows zoom')
      .not.toMatch(/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/);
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
    const minor = results.violations.filter(
      (v) => v.impact !== 'serious' && v.impact !== 'critical',
    );
    if (minor.length) {
      testInfo.annotations.push({
        type: 'axe moderate/minor',
        description: minor.map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`).join(', '),
      });
    }
    const serious = results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(serious).toEqual([]);
  });
}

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
  const stops: { name: string; indicator: string }[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
      const ring = cs.boxShadow && cs.boxShadow !== 'none';
      const name = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
      // Focus inside Google's iframe is drawn by Google's own page.
      if (el.tagName === 'IFRAME') return { name, indicator: 'iframe (Google draws it)' };
      return {
        name,
        indicator: outline
          ? `outline ${cs.outlineWidth} ${cs.outlineColor}`
          : ring
            ? `box-shadow`
            : 'NONE',
      };
    });
    if (!stop) break;
    if (stops.some((s) => s.name === stop.name)) break;
    stops.push(stop);
  }
  expect(stops.length, 'tab stops found').toBeGreaterThan(2);
  expect(stops.filter((s) => s.indicator === 'NONE')).toEqual([]);
});
