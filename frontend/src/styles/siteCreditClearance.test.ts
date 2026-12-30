import { describe, expect, it } from 'vitest';

/*
 * The credit line at the end of every page (SiteCredit) came after the page's own bottom spacer,
 * so a fixed bottom bar covered it: 45 px behind ID checks' Approve / Reject at 390 x 844, 69 px
 * behind Booking rules' save bar, 80 px behind the photos step's Send bar (measured in Chromium).
 * The bars are fixed over main's bottom padding; the rule below lifts the last line above them.
 */
// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The text inside every `@media <query> { … }` block (braces matched). */
function inMedia(query: string): string {
  let text = '';
  const opener = new RegExp(`@media ${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`, 'g');
  for (let match = opener.exec(css); match; match = opener.exec(css)) {
    let depth = 1;
    let i = opener.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    text += `${css.slice(opener.lastIndex, i - 1)}\n`;
  }
  return text;
}

/** The value of `property` in the (last) `selector { … }` rule of `text`. */
function valueOf(text: string, selector: string, property: string): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`(^|[}\\s;])${escaped}\\s*\\{([^{}]*)\\}`, 'g');
  let value: string | undefined;
  for (let match = rule.exec(text); match; match = rule.exec(text)) {
    const found = new RegExp(`${property}:\\s*([^;]+);?`).exec(match[2])?.[1];
    if (found) value = found.trim();
  }
  return value;
}

const CREDIT = ':root:has([data-action-bar], [data-action-bar-spacer]) [data-site-credit]';

describe('the credit line clears a page’s fixed bottom bar', () => {
  it('lifts it above a decision bar, the save bar and the photos step’s bar', () => {
    expect(valueOf(inMedia('(min-height: 501px)'), CREDIT, 'margin-bottom')).toBe('8rem');
  });

  it('counts the photos step’s bar too: it marks only its spacer, not data-action-bar', () => {
    expect(CREDIT).toContain('[data-action-bar-spacer]');
  });

  // On a short screen (a phone held sideways, 400% zoom) every one of those bars joins the page,
  // so nothing is over the credit and the page's own padding is all it needs.
  it('adds nothing on a short screen', () => {
    expect(valueOf(inMedia('(max-height: 500px)'), CREDIT, 'margin-bottom')).toBeUndefined();
  });
});
