import axe from 'axe-core';
import { vi } from 'vitest';

/**
 * Shared set-up for the axe scans (#92). jsdom has no layout, so colour contrast and target size
 * can't be measured here (tokens are checked in styles/contrast.test.ts; the real-browser scan is
 * in docs/04-engineering/accessibility-audit.md).
 */

/** WCAG 2.0 / 2.1 / 2.2 A and AA, plus the heading and landmark rules (best practice in axe). */
export const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
  rules: {
    'color-contrast': { enabled: false },
    'heading-order': { enabled: true },
    'empty-heading': { enabled: true },
    'page-has-heading-one': { enabled: true },
    'landmark-one-main': { enabled: true },
    'landmark-no-duplicate-main': { enabled: true },
    'landmark-main-is-top-level': { enabled: true },
    'landmark-unique': { enabled: true },
    region: { enabled: true },
  },
};

/** The `lang` of the real page shell (index.html); jsdom's empty document has none. */
const INDEX_HTML = Object.values(
  import.meta.glob<string>('/index.html', { query: '?raw', import: 'default', eager: true }),
)[0];
const PAGE_LANG = /<html[^>]*\blang="([^"]+)"/.exec(INDEX_HTML ?? '')?.[1];

/**
 * Violations as readable lines ("rule: selector | selector"), so a failure names the element.
 * The whole document by default: page-level rules (one main, a level-one heading) only run then.
 */
export async function axeViolations(
  context: axe.ElementContext = document,
  options: axe.RunOptions = AXE_OPTIONS,
): Promise<string[]> {
  if (PAGE_LANG) document.documentElement.lang = PAGE_LANG;
  const { violations } = await axe.run(context, options);
  return violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
  );
}

export interface Viewport {
  name: string;
  width: number;
}

export const PHONE: Viewport = { name: 'phone', width: 375 };
export const DESKTOP: Viewport = { name: 'desktop', width: 1280 };

/** Tailwind breakpoints (min-width, px), smallest first. */
const BREAKPOINTS: [prefix: string, min: number][] = [
  ['', 0],
  ['sm:', 640],
  ['md:', 768],
  ['lg:', 1024],
  ['xl:', 1280],
];
const DISPLAY: Record<string, string> = {
  hidden: 'none',
  block: 'block',
  'inline-block': 'inline-block',
  inline: 'inline',
  flex: 'flex',
  'inline-flex': 'inline-flex',
  grid: 'grid',
  contents: 'contents',
};

const STYLE_ID = 'a11y-test-viewport';

/**
 * Pretend the window is `width` px wide: `matchMedia` answers min-width queries (and says no to
 * reduced motion), and the Tailwind display utilities (`hidden lg:block`, `lg:hidden`...) take
 * effect, so axe sees only what that viewport shows (Vitest loads no CSS and jsdom ignores media
 * queries). Undone by `unstubGlobals` and `clearViewport`.
 */
export function setViewport({ width }: Viewport): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matchesQuery(query, width),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  clearViewport();
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = BREAKPOINTS.filter(([, min]) => width >= min)
    .flatMap(([prefix]) =>
      Object.entries(DISPLAY).map(
        ([utility, value]) => `.${(prefix + utility).replace(':', '\\:')} { display: ${value}; }`,
      ),
    )
    .join('\n');
  document.head.append(style);
}

export function clearViewport(): void {
  document.getElementById(STYLE_ID)?.remove();
}

function matchesQuery(query: string, width: number): boolean {
  const min = /min-width:\s*(\d+)px/.exec(query);
  const max = /max-width:\s*(\d+)px/.exec(query);
  if (min || max) {
    return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
  }
  return false;
}

/** Inline elements whose text axe joins to its neighbours' with no space (axe `phrasingElements`). */
const PHRASING = new Set([
  ...'A ABBR B BDI BDO BR CITE CODE DATA DFN EM I KBD MARK Q S SAMP'.split(' '),
  ...'SMALL SPAN STRONG SUB SUP TIME U VAR WBR'.split(' '),
]);

function visibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  // axe reads what is drawn: aria-hidden text still counts (it is on screen); `hidden` and
  // sr-only text do not.
  if (
    !(node instanceof Element) ||
    node.hasAttribute('hidden') ||
    node.classList.contains('sr-only')
  )
    return '';
  const inner = Array.from(node.childNodes, visibleText).join('');
  return PHRASING.has(node.tagName) || !inner ? inner : ` ${inner} `;
}

/** Lower case, punctuation dropped, spaces collapsed: how axe compares the two strings. */
const curate = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * WCAG 2.5.3 label in name, the way axe's `label-content-name-mismatch` reads it in a real
 * browser (jsdom's axe run cannot): the element's drawn text, aria-hidden parts included, with
 * sibling spans joined with no space, must appear as one phrase in its accessible name
 * (`aria-label`). Returns the two strings when it does not, so a failure shows both.
 */
export function labelInNameMismatch(element: Element): string | null {
  const shown = curate(Array.from(element.childNodes, visibleText).join(''));
  const name = curate(element.getAttribute('aria-label') ?? '');
  return !shown || name.includes(shown) ? null : `"${shown}" is not in "${name}"`;
}
