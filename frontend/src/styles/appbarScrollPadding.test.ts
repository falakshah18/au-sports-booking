import { describe, expect, it } from 'vitest';

/*
 * QA 25 Dec 2026, round 2 (found while fixing f-7): the staff phone bar grows with the text (F-06)
 * and, at 200% text, takes a second row for the page title, so it is 88 to about 150 px tall. The
 * page's scroll padding still assumed 56 px, so a control focused near the top of the page was
 * scrolled to 72 px from the top: under the sticky bar (WCAG 2.4.11). The bar publishes its real
 * height (`--staff-appbar-height`, StaffLayout); the scroll padding uses it while it is there.
 */
// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// One space between words, none inside brackets (Prettier wraps a long var() over lines).
const squash = (value: string | undefined) =>
  value?.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();

/** The text inside `@media <query> { ... }` (null: everything outside any @media block). */
function inMedia(query: string | null): string {
  if (!query) return css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  // Every block for that query (the stylesheet keeps rules by topic, so there can be several).
  let text = '';
  for (
    let at = css.indexOf(`@media ${query} {`);
    at >= 0;
    at = css.indexOf(`@media ${query} {`, at + 1)
  ) {
    let depth = 0;
    let end = css.indexOf('{', at);
    const start = end + 1;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}' && --depth === 0) break;
    }
    text += `${css.slice(start, end)}\n`;
  }
  return text;
}

/** The value of `property` in the last `selector { ... }` rule of `text`. */
function valueOf(text: string, selector: string, property: string): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`(^|[}\\s;])${escaped}\\s*\\{([^{}]*)\\}`, 'g');
  let value: string | undefined;
  for (let match = rule.exec(text); match; match = rule.exec(text)) {
    const found = new RegExp(`${property}:\\s*([^;]+);?`).exec(match[2])?.[1];
    if (found) value = squash(found);
  }
  return value;
}

describe('scroll padding under the app bar', () => {
  it("follows the staff phone bar's or the student bar's real height, else 56 px", () => {
    expect(valueOf(inMedia(null), 'html', 'scroll-padding-top')).toBe(
      'calc(var(--top-bar-height) + 1em)',
    );
    // Round 4: StudentLayout's bar publishes its height too (only one layout is drawn at a time).
    expect(valueOf(inMedia(null), ':root', '--top-bar-height')).toBe(
      'var(--staff-appbar-height, var(--student-appbar-height, var(--spacing-appbar)))',
    );
  });

  // Round 3 (26 Dec 2026): from lg the phone bar is hidden and its height removed, and 56 px was
  // kept for the desktop bars, which are 4rem (StaffLayout's h-16, StudentLayout's min-h-16 and
  // its 1 px rule): with larger text a focused field went under the bar.
  it('keeps the desktop bar from lg: 4rem and its 1 px rule', () => {
    expect(valueOf(inMedia('(width >= 64rem)'), ':root', '--top-bar-height')).toBe(
      'var(--staff-appbar-height, var(--student-appbar-height, calc(4em + 1px)))',
    );
  });

  // Round 3: History's sticky column names (from md) were not counted, so focus moved back up the
  // list landed under them. Their row is 2.5rem + 2px (HistoryPage.stickyHeader.test.tsx).
  it("adds History's sticky column names while they are on the page", () => {
    expect(
      valueOf(inMedia('(width >= 48rem)'), ':root:has([data-sticky-head])', 'scroll-padding-top'),
    ).toBe('calc(var(--top-bar-height) + 2.5em + 2px + 1em)');
    // A tablet on its side (500 px tall or less): the bar scrolls away and the names stick at the
    // top.
    expect(
      valueOf(
        inMedia('(width >= 48rem) and (width < 64rem) and (max-height: 500px)'),
        ':root:has([data-sticky-head])',
        'scroll-padding-top',
      ),
    ).toBe('calc(env(safe-area-inset-top) + 2.5em + 2px + 1em)');
  });

  // On <html> itself WebKit counts rem at the browser's 16 px, not at the page's text size (200%
  // text: 16 px, not 32), so sizes there are in em, which is the page's text size on <html>.
  it('measures in em, not rem, on <html>', () => {
    const values = [
      valueOf(inMedia(null), 'html', 'scroll-padding-top'),
      valueOf(inMedia(null), ':root', '--top-bar-height'),
      valueOf(inMedia('(width >= 64rem)'), ':root', '--top-bar-height'),
      valueOf(inMedia('(width >= 48rem)'), ':root:has([data-sticky-head])', 'scroll-padding-top'),
    ];
    for (const value of values) expect(value).not.toMatch(/rem/);
  });
});
