/**
 * Brand assets. #107 (17 Dec 2026) kept the AU logo out of the app; the owner reversed that on
 * 21-22 Dec 2026: the bars and sign-in show Ahmedabad University's official logo, and the tab,
 * apple-touch and PWA icons are the official mark on white. The app is "Ahmedabad University
 * Sports Booking" ("Sports Booking" under the home-screen icon), never "AU". The manifest and
 * index.html must point only at files that exist, and images ship as WebP.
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
  short_name: string;
  description: string;
  icons: Icon[];
};

const APP_NAME = 'Ahmedabad University Sports Booking';
/** "AU" as a word: the University is never shortened where people can read it (22 Dec 2026). */
const AU_WORD = /\bAU\b/;

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...Array.from(bytes.slice(from, to)));

describe('brand assets', () => {
  it('ships the four official logos as WebP (RIFF/WEBP), and no PNG or JPEG copies of them', () => {
    const files = readdirSync(brand);
    for (const name of ['au-logo', 'au-logo-reverse', 'au-mark', 'au-mark-reverse']) {
      expect(files, name).toContain(`${name}.webp`);
      const bytes = readFileSync(resolve(brand, `${name}.webp`));
      expect(ascii(bytes, 0, 4), name).toBe('RIFF');
      expect(ascii(bytes, 8, 12), name).toBe('WEBP');
    }
    expect(files.filter((name) => /^au-(logo|mark).*\.(png|jpe?g)$/i.test(name))).toEqual([]);
    // The old text wordmark component is gone; Wordmark renders the official logo image.
    expect(existsSync(resolve(cwd, 'src/components/brand/Logo.tsx'))).toBe(false);
  });

  it('has an SVG favicon with the official mark, and no text, script or old calendar glyph', () => {
    const svg = readFileSync(resolve(brand, 'icon.svg'), 'utf8');
    expect(svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toMatch(/<image [^>]*href="data:image\/(png|webp);base64,/);
    expect(svg).not.toMatch(/<text|<script|on\w+=|href="(?!data:)/i);
    // The neutral calendar-plus glyph of #107 is gone.
    expect(svg).not.toContain('M16 18h6');
    // Small enough to inline in the first paint.
    expect(svg.length).toBeLessThan(8 * 1024);
  });

  it('names the app in full in the manifest, with "Sports Booking" under the home-screen icon', () => {
    expect(manifest.name).toBe(APP_NAME);
    expect(manifest.short_name).toBe('Sports Booking');
    // Short enough not to be cut off under a phone's home-screen icon.
    expect(manifest.short_name.length).toBeLessThanOrEqual(15);
    for (const text of [manifest.name, manifest.short_name, manifest.description]) {
      expect(text).not.toMatch(AU_WORD);
    }
  });

  it('lists 192, 512 and maskable 512 PNG icons that exist, are square and are the stated size', () => {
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

  it('index.html names the app in full, links only icon files that exist and never says "AU"', () => {
    const html = readFileSync(resolve(cwd, 'index.html'), 'utf8');
    expect(html).toContain(`<title>${APP_NAME}</title>`);
    expect(html).toContain(`<meta name="application-name" content="${APP_NAME}" />`);
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Sports Booking" />');
    const hrefs = [...html.matchAll(/href="(\/src\/assets\/brand\/[^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThanOrEqual(3);
    for (const href of hrefs) expect(existsSync(resolve(cwd, `.${href}`)), href).toBe(true);
    expect(html).not.toMatch(/prefers-color-scheme/);
    // Visible text only (comments may mention the rule itself).
    const visible = html.replace(/<!--[\s\S]*?-->/g, '');
    expect(visible.match(/<title>([^<]*)<\/title>/)?.[1]).not.toMatch(AU_WORD);
    for (const [, content] of visible.matchAll(/<meta name="[^"]*" content="([^"]*)"/g)) {
      expect(content).not.toMatch(AU_WORD);
    }
  });
});
