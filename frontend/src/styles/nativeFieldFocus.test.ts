import { describe, expect, it } from 'vitest';

/*
 * F-10 follow-up (QA 25 Dec 2026). While some parts of the browser's own date and time fields have
 * focus (Chromium's AM/PM, some parts of a date), the field matches neither `:focus` nor
 * `:focus-visible`, so the app-wide ring did not show there. Each page added its own
 * `focus-within:` ring, and Activity log's From and To were missed. Now one rule in index.css
 * covers every such field, and no page adds or removes one of its own (one ring, never two, never
 * none). Checked in Chrome by e2e/super-admin-native-fields.spec.ts; this keeps it in place.
 */
// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every source file of the app (not tests), as text. */
const sources = Object.entries(
  import.meta.glob<string>(['/src/**/*.tsx', '!/src/**/*.test.tsx', '!/src/test/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
);

const NATIVE_TYPES = ['date', 'time', 'datetime-local', 'month', 'week'];

/** The body of the first `<at-rule> {` block, braces matched. */
function blockAfter(text: string, opener: RegExp): string | null {
  const match = opener.exec(text);
  if (!match) return null;
  let depth = 1;
  let i = match.index + match[0].length;
  for (; i < text.length && depth > 0; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') depth -= 1;
  }
  return text.slice(match.index + match[0].length, i - 1);
}

/** `selector { declarations }` rules at the top level of `text` (nested blocks skipped). */
function rules(text: string): Array<{ selector: string; body: string }> {
  const found: Array<{ selector: string; body: string }> = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let match = rule.exec(text); match; match = rule.exec(text)) {
    found.push({ selector: match[1].trim(), body: match[2] });
  }
  return found;
}

const declaration = (body: string, name: string) =>
  new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(body)?.[1].trim().replace(/\s+/g, ' ');

/** A JSX opening tag from `start` (`<input` or `<Input`) to its closing `>`, braces matched. */
function openingTag(source: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (depth === 0 && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (ch === '>' && depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

/** Every native date or time field the app renders: file, its type and its opening tag. */
function nativeFields() {
  const fields: Array<{ file: string; type: string; tag: string }> = [];
  for (const [file, source] of sources) {
    const opener = /<(?:input|Input)\b/g;
    for (let match = opener.exec(source); match; match = opener.exec(source)) {
      const tag = openingTag(source, match.index);
      const type = /\btype=(?:"|\{\s*['"])([a-z-]+)/.exec(tag)?.[1];
      if (type && NATIVE_TYPES.includes(type)) fields.push({ file, type, tag });
    }
  }
  return fields;
}

describe('the focus ring on native date and time fields', () => {
  it('is one rule in the base layer: :focus-within on every date and time type', () => {
    const base = blockAfter(css, /@layer\s+base\s*\{/);
    expect(base, 'index.css has an @layer base block').not.toBeNull();
    const ring = rules(base!).find(
      (r) =>
        r.selector.includes(':focus-within') &&
        NATIVE_TYPES.every((type) =>
          new RegExp(`\\[type=['"]?${type}['"]?(\\s+i)?\\]`).test(r.selector),
        ),
    );
    expect(ring, 'a :focus-within rule naming every date and time type').toBeDefined();
    // Only native inputs: never every element with focus inside it.
    expect(ring!.selector).toMatch(/^input:is\(/);
  });

  it('is the same ring as every other control (the :focus-visible rule)', () => {
    const base = rules(blockAfter(css, /@layer\s+base\s*\{/)!);
    const visible = base.find((r) => r.selector === ':focus-visible')!;
    const ring = base.find((r) => r.selector.includes(':focus-within'))!;
    expect(declaration(ring.body, 'outline')).toBe(declaration(visible.body, 'outline'));
    expect(declaration(ring.body, 'outline-offset')).toBe(
      declaration(visible.body, 'outline-offset'),
    );
    expect(declaration(ring.body, 'outline')).toBe('3px solid var(--color-blue)');
  });

  it('finds every field it guards (Activity log, History, Block courts, Booking rules, ID checks)', () => {
    const files = new Set(nativeFields().map((f) => f.file.replace(/^\/src\//, '')));
    for (const file of [
      'features/audit/AuditPage.tsx',
      'features/history/HistoryPage.tsx',
      'features/blocks/WhenFields.tsx',
      'features/blocks/EditBlockForm.tsx',
      'features/settings/RuleParts.tsx',
      'features/verifications/ExpiryLine.tsx',
      'features/verifications/ManagePanel.tsx',
    ]) {
      expect(files, file).toContain(file);
    }
    expect(nativeFields().filter((f) => f.file.endsWith('AuditPage.tsx'))).toHaveLength(2);
  });

  it('no field adds a ring of its own, or takes the outline away', () => {
    const own = nativeFields().filter((field) =>
      /outline-(none|hidden|0)\b|(focus|focus-visible|focus-within):(outline|ring)/.test(field.tag),
    );
    expect(own.map((f) => `${f.file}: ${f.tag.slice(0, 80)}`)).toEqual([]);
    // Nor a class constant for one: a file with a native field holds no focus-within ring.
    const files = new Set(nativeFields().map((f) => f.file));
    const withRing = sources
      .filter(([file, source]) => files.has(file) && /focus-within:(outline|ring)/.test(source))
      .map(([file]) => file);
    expect(withRing).toEqual([]);
  });

  it('the shared field classes never take the outline away', async () => {
    const { controlClasses } = await import('@/components/ui/Field');
    expect(controlClasses).not.toMatch(/outline-(none|hidden|0)\b/);
  });
});
