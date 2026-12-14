import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * Rules the app breaks today on a page we scan; each is left out of that scan only, and the full
 * audit (#92) owns the fix. Remove an entry when its page passes.
 */
export const knownUntilAudit = {
  // Today board: greyed past-time cells fail contrast, and their visible text ("Empty") is not
  // in their accessible name.
  todayBoard: ['color-contrast', 'label-content-name-mismatch'],
  // Student pages: a slot's accessible name ("11:00 PM, Court, Available") does not contain its
  // visible text ("11:00 PM Available") as one phrase; the mobile tab bar has the same problem ("Profile").
  bookGrid: ['label-content-name-mismatch'],
} as const;

/** Fails on serious or critical axe issues on the current page (the full audit is #92). */
export async function expectNoSeriousA11yIssues(
  page: Page,
  skipRules: readonly string[] = [],
): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).disableRules([...skipRules]).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map(
      (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    ),
  ).toEqual([]);
}
