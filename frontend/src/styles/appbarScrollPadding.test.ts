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

describe('scroll padding under the app bar', () => {
  it("follows the staff phone bar's real height, and 56 px where there is none", () => {
    const html = /(^|\s)html\s*\{([^{}]*)\}/.exec(css)?.[2] ?? '';
    const value = /scroll-padding-top:\s*([^;]+);/.exec(html)?.[1].replace(/\s+/g, ' ').trim();
    expect(value).toBe('calc(var(--staff-appbar-height, var(--spacing-appbar)) + 1rem)');
  });
});
