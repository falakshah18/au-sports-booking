import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * Rules the app breaks today on a page we scan; each is left out of that scan only, and the full
 * audit (#92) owns the fix. Remove an entry when its page passes.
 */
export const knownUntilAudit = {
  // Today board: a cell's visible text ("Empty") is not in its accessible name. (Its colour
  // contrast passes since #92; checked against the stack on 15 Dec 2026.)
  todayBoard: ['label-content-name-mismatch'],
  // Student pages: a slot's accessible name ("11:00 PM, Court, Available") does not contain its
  // visible text ("11:00 PM Available") as one phrase; the mobile tab bar has the same problem ("Profile").
  bookGrid: ['label-content-name-mismatch'],
} as const;

/** The browser members expectNoSeriousA11yIssues reads (the e2e tsconfig has no DOM lib). */
interface AnimatedDocument {
  getAnimations(): Array<{
    playState: string;
    effect: { getTiming(): { iterations?: number } } | null;
  }>;
}

/** Fails on serious or critical axe issues on the current page (the full audit is #92). */
export async function expectNoSeriousA11yIssues(
  page: Page,
  skipRules: readonly string[] = [],
): Promise<void> {
  // axe reads colour contrast from computed styles, so a sheet still sliding up or fading in
  // (animate-sheet-up / animate-fade-in) reads as low contrast and the scan flakes. Wait for every
  // finite animation to finish first; endless ones (spinners, skeleton pulses) are ignored.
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
  const { violations } = await new AxeBuilder({ page }).disableRules([...skipRules]).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map(
      (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    ),
  ).toEqual([]);
}
