import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** The browser members expectNoSeriousA11yIssues reads (the e2e tsconfig has no DOM lib). */
interface AnimatedDocument {
  getAnimations(): Array<{
    playState: string;
    effect: { getTiming(): { iterations?: number } } | null;
  }>;
}

/**
 * Waits until every finite animation on the page has finished; endless ones (spinners, skeleton
 * pulses) are ignored. A sheet still sliding up (animate-sheet-up, 180ms) moves anything measured
 * in the viewport, so geometry read mid-animation is wrong (two `boundingBox()` calls a few ms
 * apart can differ by 2–3px).
 */
export async function waitForAnimations(page: Page): Promise<void> {
  // A function, not a string: the app's CSP refuses string evaluation. The e2e tsconfig has no
  // DOM types, so the few browser members used here are typed locally.
  await page.waitForFunction(
    () => {
      const doc = (globalThis as unknown as { document: AnimatedDocument }).document;
      return doc
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity);
    },
    undefined,
    { timeout: 5_000 },
  );
}

/** Fails on serious or critical axe issues on the current page; no rule is skipped (#92). */
export async function expectNoSeriousA11yIssues(page: Page): Promise<void> {
  // axe reads colour contrast from computed styles, so a sheet still sliding up or fading in
  // (animate-sheet-up / animate-fade-in) reads as low contrast and the scan flakes.
  await waitForAnimations(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  // Each failing element with axe's reason ("insufficient color contrast of 4.3 (foreground
  // color: …)"), so a report says what to change, not only where.
  expect(
    serious.map(
      (v) =>
        `${v.id} (${v.impact}) on ${page.url()}: ${v.nodes
          .map((n) => {
            const why = [...n.any, ...n.all, ...n.none].find((check) => check.message)?.message;
            return why ? `${n.target.join(' ')} [${why}]` : n.target.join(' ');
          })
          .join(', ')}`,
    ),
  ).toEqual([]);
}
