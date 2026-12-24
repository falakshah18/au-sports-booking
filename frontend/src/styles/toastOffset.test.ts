import { describe, expect, it } from 'vitest';

/*
 * Toast lift (--toast-offset), live test of #354 (23 Dec 2026). On a short screen (max-height
 * 500px: a phone on its side, 400% zoom) the staff tabs and decision bars join the page
 * (StaffLayout, ReviewPanel, BulkDecisionPanel, StickySaveBar), so a staff toast sits on the bottom
 * edge: it floated 64 px up over the page with nothing under it. Student tabs stay fixed there, so
 * student pages keep the tab lift. --toast-offset-lg is unchanged.
 */
// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The bodies of every `@media (max-height: 500px) { … }` block, braces matched. */
function shortScreenBlocks(): string[] {
  const blocks: string[] = [];
  const opener = /@media\s*\(max-height:\s*500px\)\s*\{/g;
  for (let match = opener.exec(css); match; match = opener.exec(css)) {
    let depth = 1;
    let i = opener.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    blocks.push(css.slice(opener.lastIndex, i - 1));
  }
  return blocks;
}

/** `selector { --name: value }` rules in source order (the last match wins: equal specificity). */
function offsetRules(text: string, name: string) {
  const rules: Array<{ selector: string; value: string }> = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let match = rule.exec(text); match; match = rule.exec(text)) {
    const value = new RegExp(`${name}:\\s*([^;]+);?`).exec(match[2])?.[1].trim();
    if (value) rules.push({ selector: match[1].trim(), value });
  }
  return rules;
}

describe('--toast-offset on a short screen', () => {
  it('is 0px on staff pages, with or without a decision bar, and comes after the bar rule', () => {
    const rules = shortScreenBlocks().flatMap((block) => offsetRules(block, '--toast-offset'));
    const staff = rules.findIndex((r) => r.selector === ':root:has([data-staff-shell])');
    expect(staff).toBeGreaterThanOrEqual(0);
    expect(rules[staff].value).toBe('0px');
    // Same specificity as `:root:has([data-action-bar])`, so it must come later to win.
    const bar = rules.findIndex((r) => r.selector === ':root:has([data-action-bar])');
    expect(bar).toBeGreaterThanOrEqual(0);
    expect(staff).toBeGreaterThan(bar);
  });

  it('keeps the tab lift for student pages: no short-screen rule drops it for every tab bar', () => {
    const rules = shortScreenBlocks().flatMap((block) => offsetRules(block, '--toast-offset'));
    expect(rules.filter((r) => r.selector.includes('[data-bottom-tabs]'))).toEqual([]);
    expect(rules.find((r) => r.selector === ':root:has([data-action-bar])')?.value).toBe(
      'var(--spacing-tabbar)',
    );
    expect(offsetRules(css, '--toast-offset')).toContainEqual({
      selector: ':root:has([data-bottom-tabs])',
      value: 'var(--spacing-tabbar)',
    });
  });

  it('leaves --toast-offset-lg as it was', () => {
    expect(offsetRules(css, '--toast-offset-lg')).toEqual([
      {
        selector: ':root:has([data-action-bar])',
        value: 'calc(var(--spacing-actionbar) + 1.5rem)',
      },
    ]);
  });
});
