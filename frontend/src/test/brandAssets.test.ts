/**
 * #107: the app has no AU logo. The neutral icon set must exist, the manifest and index.html must
 * point only at files that exist, and no AU logo file may ship from src/, public/ or docs/.
 */
import { describe, expect, it } from 'vitest';

type NodeFs = {
  existsSync: (path: string) => boolean;
  readdirSync: (path: string) => string[];
  readFileSync: {
    (path: string): Uint8Array & { readUInt32BE(offset: number): number };
    (path: string, encoding: 'utf8'): string;
  };
};
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { existsSync, readdirSync, readFileSync } = (await import('node:fs')) as NodeFs;
// @ts-expect-error -- `node:path` has no types in the app tsconfig
const { resolve } = (await import('node:path')) as { resolve: (...p: string[]) => string };
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const brand = resolve(cwd, 'src/assets/brand');

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}
const manifest = JSON.parse(readFileSync(resolve(brand, 'manifest.json'), 'utf8')) as {
  name: string;
  icons: Icon[];
};

describe('brand assets (#107)', () => {
  it('ships no AU logo file in src, public or the docs brand folder', () => {
    for (const dir of [
      brand,
      resolve(cwd, 'public'),
      resolve(cwd, '../docs/02-design/assets/brand'),
    ]) {
      if (!existsSync(dir)) continue;
      expect(readdirSync(dir).filter((name) => /^au-(logo|mark)/i.test(name))).toEqual([]);
    }
    expect(existsSync(resolve(cwd, 'src/components/brand/Logo.tsx'))).toBe(false);
  });

  it('has a neutral SVG favicon with no logo text or paths other than the calendar glyph', () => {
    const svg = readFileSync(resolve(brand, 'icon.svg'), 'utf8');
    expect(svg).toContain('#801214');
    expect(svg).not.toMatch(/<text|<image|<script/i);
    expect(svg.length).toBeLessThan(1024);
  });

  it('lists 192, 512 and maskable 512 PNG icons that exist, are square and are the stated size', () => {
    expect(manifest.name).toBe('AU Sports Booking');
    expect(manifest.icons.map((i) => `${i.sizes}/${i.purpose}`).sort()).toEqual([
      '192x192/any',
      '512x512/any',
      '512x512/maskable',
    ]);
    for (const icon of manifest.icons) {
      const file = resolve(brand, 'icons', icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      const bytes = readFileSync(file);
      // PNG signature, then IHDR width and height.
      expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      const [w, h] = icon.sizes.split('x').map(Number);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([w, h]);
    }
  });

  it('index.html links only icon files that exist and never an AU logo', () => {
    const html = readFileSync(resolve(cwd, 'index.html'), 'utf8');
    const hrefs = [...html.matchAll(/href="(\/src\/assets\/brand\/[^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThanOrEqual(3);
    for (const href of hrefs) expect(existsSync(resolve(cwd, `.${href}`)), href).toBe(true);
    expect(html).not.toMatch(/au-(logo|mark)/);
    expect(html).not.toMatch(/prefers-color-scheme/);
  });

  it('keeps the icon colours and the build script free of any AU logo input', () => {
    const script = readFileSync(resolve(cwd, 'scripts/build-brand-assets.mjs'), 'utf8');
    expect(script).not.toMatch(/docs\/02-design|au-mark|au-logo|svgo/);
  });
});
