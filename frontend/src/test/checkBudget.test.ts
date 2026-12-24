/**
 * The CI performance budget (#93, scripts/check-budget.mjs) run against small fake builds: it must
 * fail with a clear message when a first visit grows past its budget, measure gzip (not raw
 * bytes) consistently, follow static imports but not lazy `import()` chunks, and never depend on
 * timing.
 */
import { afterEach, describe, expect, it } from 'vitest';

// The app tsconfig has no Node types (a global `/// <reference types="node" />` here would leak
// into every test file); the few Node functions used are typed here, as in styles/contrast.test.ts.
type NodeFs = {
  mkdirSync: (path: string, options: { recursive: true }) => void;
  mkdtempSync: (prefix: string) => string;
  rmSync: (path: string, options: { recursive: true; force: true }) => void;
  writeFileSync: (path: string, data: string) => void;
};
type NodePath = {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
};
type SpawnResult = { status: number | null; stdout: string; stderr: string };
type NodeChildProcess = {
  spawnSync: (command: string, args: string[], options: { encoding: 'utf8' }) => SpawnResult;
};
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = (await import('node:fs')) as NodeFs;
// @ts-expect-error -- `node:os` has no types in the app tsconfig
const { tmpdir } = (await import('node:os')) as { tmpdir: () => string };
// @ts-expect-error -- `node:path` has no types in the app tsconfig
const { join, resolve } = (await import('node:path')) as NodePath;
// @ts-expect-error -- `node:child_process` has no types in the app tsconfig
const { spawnSync } = (await import('node:child_process')) as NodeChildProcess;
const nodeProcess = (globalThis as unknown as { process: { cwd(): string; execPath: string } })
  .process;

// Vitest runs from frontend/ (as `pnpm test` does in CI); jsdom's import.meta.url is not a file URL.
const SCRIPT = resolve(nodeProcess.cwd(), 'scripts/check-budget.mjs');
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Text that gzip cannot shrink much (a seeded PRNG, so every run is identical). */
function incompressible(bytes: number, seed = 1): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$';
  let x = seed >>> 0 || 1;
  let out = '';
  for (let i = 0; i < bytes; i++) {
    // xorshift32; the top 6 bits pick a character.
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out += alphabet[x >>> 26];
  }
  return `const s="${out}";`;
}

type Files = Record<string, string>;

/** A fake Vite build: index.html loads index-e1.js; every page is its own chunk. */
function build(overrides: Files = {}, remove: string[] = []): string {
  const dist = mkdtempSync(join(tmpdir(), 'budget-'));
  made.push(dist);
  const files: Files = {
    'index.html':
      '<!doctype html><script type="module" crossorigin src="/assets/index-e1.js"></script>' +
      '<link rel="modulepreload" crossorigin href="/assets/vendor-v1.js">' +
      '<link\n  rel="preload"\n  as="font"\n  type="font/woff2"\n  crossorigin\n  href="/assets/source-sans-3-latin-400-normal-f1.woff2"\n/>' +
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/source-sans-3-latin-600-normal-f2.woff2">',
    'assets/index-e1.js':
      'import{a}from"./vendor-v1.js";const r=[()=>import("./LoginPage-l1.js"),()=>import("./BookPage-b1.js"),()=>import("./StaffHomePage-s1.js"),()=>import("./PhotosPage-p1.js")];',
    'assets/vendor-v1.js': 'export const a=1;',
    'assets/LoginPage-l1.js': 'const g=()=>import("./GoogleSignInButton-g1.js");export default 1;',
    'assets/GoogleSignInButton-g1.js': 'const u="https://accounts.google.com/gsi/client";',
    'assets/BookPage-b1.js': 'import{a}from"./vendor-v1.js";export default a;',
    'assets/StaffHomePage-s1.js': 'export default 2;',
    'assets/PhotosPage-p1.js': 'const h=()=>import("./heic2any-h1.js");export default 3;',
    'assets/heic2any-h1.js': `const lib="libheif";${incompressible(400_000, 7)}`,
    'assets/index-c1.css': 'body{margin:0}',
    'assets/source-sans-3-latin-400-normal-f1.woff2': 'woff2',
    'assets/source-sans-3-latin-600-normal-f2.woff2': 'woff2',
    ...overrides,
  };
  for (const name of remove) delete files[name];
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dist, name, '..'), { recursive: true });
    writeFileSync(join(dist, name), text);
  }
  return dist;
}

function check(dist: string) {
  const run = spawnSync(nodeProcess.execPath, [SCRIPT, dist], { encoding: 'utf8' });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

describe('check-budget', () => {
  it('passes a build within every budget and leaves lazy-only chunks out of the first visit', () => {
    const { code, out, err } = check(build());
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toContain('Performance budget met.');
  });

  it('fails with a clear message naming the route, the size, the budget and the largest chunk', () => {
    const { code, err } = check(build({ 'assets/BookPage-b1.js': incompressible(300_000) }));
    expect(code).toBe(1);
    expect(err).toContain('Performance budget failed');
    expect(err).toMatch(/\/book: first-visit JS is \d+\.\d KB gzipped, over the 200\.0 KB budget/);
    expect(err).toContain('largest: BookPage-b1.js');
    expect(err).not.toContain('/login:');
    expect(err).not.toContain('/admin:');
  });

  it('budgets gzip, not raw bytes: 1 MB of repetitive code passes, 300 KB of noise fails', () => {
    const repetitive = `const s="${'a'.repeat(1_000_000)}";`;
    expect(check(build({ 'assets/BookPage-b1.js': repetitive })).code).toBe(0);
    expect(check(build({ 'assets/StaffHomePage-s1.js': incompressible(400_000) })).code).toBe(1);
  });

  it('counts static imports transitively, and only for the routes that reach them', () => {
    const { code, err } = check(
      build({
        'assets/StaffHomePage-s1.js': 'import"./shared-x1.js";export default 2;',
        'assets/shared-x1.js': 'import{b}from"./big-y1.js";',
        'assets/big-y1.js': incompressible(400_000),
      }),
    );
    expect(code).toBe(1);
    expect(err).toMatch(/\/admin: first-visit JS is .* over the 250\.0 KB budget/);
    expect(err).not.toContain('/book:');
  });

  it('counts the chunk /login loads on render (the Google button) in the /login first visit', () => {
    const { code, err } = check(
      build({ 'assets/GoogleSignInButton-g1.js': incompressible(320_000) }),
    );
    expect(code).toBe(1);
    expect(err).toMatch(/\/login: first-visit JS/);
  });

  it('does not count a chunk reached only through import(), however big', () => {
    // heic2any-h1.js is 400 KB of noise, only imported lazily from the photos page.
    expect(check(build()).code).toBe(0);
  });

  it('does not flag a first-visit chunk that only lazy-loads a library (its file name appears)', () => {
    const { code, err } = check(
      build({
        'assets/BookPage-b1.js': 'const h=()=>import("./heic2any-h1.js");export default 1;',
      }),
    );
    expect(err).toBe('');
    expect(code).toBe(0);
  });

  it('fails when a lazy-only library is imported statically by a first-visit chunk', () => {
    const { code, err } = check(
      build({ 'assets/BookPage-b1.js': 'import"./heic2any-h1.js";export default 1;' }),
    );
    expect(code).toBe(1);
    expect(err).toContain('/book: heic2any is in the first visit (heic2any-h1.js)');
  });

  it('fails when a lazy-only library is inlined into the entry chunk (found by its code)', () => {
    const { code, err } = check(
      build({ 'assets/index-e1.js': 'const x="recharts-wrapper";import"./vendor-v1.js";' }),
    );
    expect(code).toBe(1);
    expect(err).toContain('/login: recharts is in the first visit (index-e1.js)');
  });

  it('allows Google sign-in code on /login only', () => {
    const { code, err } = check(
      build({ 'assets/BookPage-b1.js': 'const u="https://accounts.google.com/gsi/client";' }),
    );
    expect(code).toBe(1);
    expect(err).toContain('/book: @react-oauth/google is in the first visit (BookPage-b1.js)');
    expect(err).not.toContain('/login: @react-oauth/google');
  });

  it('fails when a route chunk cannot be found instead of passing quietly', () => {
    const { code, err } = check(build({}, ['assets/BookPage-b1.js']));
    expect(code).toBe(1);
    expect(err).toContain('/book: could not find exactly one chunk for BookPage');
  });

  it('fails on CSS over budget, too many woff2 files and non-latin font subsets', () => {
    const fonts: Files = {};
    for (let i = 0; i < 4; i++) fonts[`assets/a-latin-${i}00-normal-f${i}.woff2`] = 'w';
    const { code, err } = check(
      build({
        ...fonts,
        'assets/b-cyrillic-400-normal-f9.woff2': 'w',
        'assets/index-c1.css': incompressible(60_000),
      }),
    );
    expect(code).toBe(1);
    expect(err).toMatch(/CSS is \d+\.\d KB gzipped, over the 35\.0 KB budget/);
    // Five again since the reading pages dropped Roboto 400 for the app's body font (23 Dec 2026;
    // six from 21 Dec).
    expect(err).toContain('7 woff2 files, over the limit of 5');
    expect(err).toContain('non-latin font subsets in dist: b-cyrillic-400-normal-f9.woff2');
  });

  it('fails when a font preload points at a file the build did not emit (an unrewritten path)', () => {
    const dist = build({
      'index.html':
        '<script type="module" src="/assets/index-e1.js"></script>' +
        '<link rel="preload" as="font" crossorigin href="/node_modules/@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2">' +
        '<link rel="preload" as="font" crossorigin href="/assets/source-sans-3-latin-600-normal-f2.woff2">',
    });
    const { code, err } = check(dist);
    expect(code).toBe(1);
    expect(err).toContain(
      'index.html preloads a font that is not in dist/assets: /node_modules/@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2',
    );
  });

  it('fails when Source Sans 3 400 or 600 is not preloaded', () => {
    const dist = build({
      'index.html':
        '<script type="module" src="/assets/index-e1.js"></script>' +
        '<link rel="preload" as="font" crossorigin href="/assets/source-sans-3-latin-400-normal-f1.woff2">',
    });
    const { code, err } = check(dist);
    expect(code).toBe(1);
    expect(err).toContain('index.html does not preload source-sans-3-latin-600');
  });

  it('fails clearly when there is no build', () => {
    const { code, err } = check(join(tmpdir(), 'no-such-dist-for-budget'));
    expect(code).toBe(1);
    expect(err).toContain('run `pnpm build` first');
  });

  it('gives the same result every run (bytes only, no timing)', () => {
    const dist = build({ 'assets/BookPage-b1.js': incompressible(300_000) });
    expect(check(dist).err).toBe(check(dist).err);
  });
});
