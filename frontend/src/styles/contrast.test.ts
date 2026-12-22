import { describe, expect, it } from 'vitest';

/*
 * Colour contrast of the design tokens as used (WCAG 1.4.3 text 4.5:1, 1.4.11 UI parts and focus
 * ring 3:1). jsdom can't render, so the token pairs the components use are checked here; the
 * real-browser axe scan in docs/04-engineering/accessibility-audit.md checks the pages.
 */
// Vitest runs with `css: false`, which empties `?raw` imports of CSS, so the file is read from disk.
// The app tsconfig has no Node types; the one function used is typed here.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const fs = (await import('node:fs')) as { readFileSync(path: string, encoding: 'utf8'): string };
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = fs.readFileSync(`${cwd}/src/styles/index.css`, 'utf8');
/** Every source file (not tests), as text. */
const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const tokens: Record<string, string> = Object.fromEntries(
  [...css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]),
);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(fg: string, bg: string): number {
  const [a, b] = [luminance(tokens[fg]), luminance(tokens[bg])].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

/** [text token, background token] pairs the components put together. */
const TEXT_PAIRS: [string, string][] = [
  ['ink', 'white'],
  // Booked, closed and past words on the board and in its colour key, on the student panel's paper.
  ['dim', 'paper'],
  ['dim', 'white'],
  ['dim', 'canvas'],
  ['ink', 'canvas'],
  ['ink', 'offwhite'],
  ['ink', 'gold-tint'],
  ['ink', 'amber-tint'],
  ['charcoal', 'white'],
  ['charcoal', 'canvas'],
  ['slate', 'white'],
  ['slate', 'canvas'],
  ['slate', 'offwhite'],
  ['slate', 'booked'],
  ['slate', 'blocked'],
  ['au-red', 'white'],
  ['au-red', 'canvas'],
  ['au-red', 'au-red-tint'],
  ['green', 'white'],
  ['green', 'green-tint'],
  ['amber', 'amber-tint'],
  ['danger', 'white'],
  ['danger', 'danger-tint'],
  ['blue', 'blue-tint'],
  ['gold-dark', 'gold-tint'],
  ['white', 'au-red'],
  ['white', 'au-red-dark'],
  ['white', 'green'],
  ['white', 'danger'],
  ['white', 'ink'],
  ['white', 'charcoal'],
  ['gold-tint', 'ink'],
];

/** Borders of inputs and controls, and the focus rings, against what is around them. */
const UI_PAIRS: [string, string][] = [
  ['control', 'white'],
  ['control', 'canvas'],
  ['control', 'offwhite'],
  ['blue', 'white'],
  ['blue', 'canvas'],
  ['blue', 'offwhite'],
  ['white', 'au-red'],
  ['au-red', 'white'],
  ['green', 'white'],
];

describe('design-token contrast', () => {
  it('reads every token from index.css', () => {
    for (const [fg, bg] of [...TEXT_PAIRS, ...UI_PAIRS]) {
      expect(tokens[fg], fg).toMatch(/^#/);
      expect(tokens[bg], bg).toMatch(/^#/);
    }
  });

  it.each(TEXT_PAIRS)('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)('UI part %s on %s is at least 3:1', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3);
  });
});

describe('low-contrast tokens are never used for text', () => {
  // grey (2.9:1 on white), line and line-strong are for dividers and decoration only.
  const LOW =
    /\b(?:placeholder:)?text-(?:grey|line|line-strong|control|green-line|amber-line|blocked-line|gold)(?![\w-])/;

  it('no component sets text in grey, line, control or the status border colours', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const offenders = Object.entries(sources).flatMap(([path, text]) => {
      const found = LOW.exec(text);
      return found ? [`${path}: ${found[0]}`] : [];
    });
    expect(offenders).toEqual([]);
  });
});

describe('reduced motion (2.3.3, design-system.md §8)', () => {
  it('turns animations, transitions and smooth scrolling off when the user asks', () => {
    const block =
      /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)}\s*}/.exec(css)?.[1] ?? '';
    expect(block).toMatch(/animation-duration:\s*0\.01ms !important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms !important/);
    expect(block).toMatch(/scroll-behavior:\s*auto !important/);
  });
});
