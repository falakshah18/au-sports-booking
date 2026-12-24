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

  /*
   * Raters (22 Dec 2026): the description named three sports (there are ten), and with Chrome's
   * "Darken websites" or Samsung Internet's dark mode the brand red turned salmon and selected
   * states vanished: the app has no dark theme, so it opts out of forced darkening.
   */
  it('index.html describes every sport, as the manifest does, and opts out of forced dark mode', () => {
    const html = readFileSync(resolve(cwd, 'index.html'), 'utf8');
    const description = html.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1];
    expect(description).toBe(manifest.description);
    expect(description).not.toMatch(/badminton|table tennis|tennis/i);
    expect(html).toContain('<meta name="color-scheme" content="only light" />');
  });
});

/*
 * Cross-browser report (23 Dec 2026): browsers and bots ask for /favicon.ico and /robots.txt all
 * the time, and each miss cost Firebase's 21 KB default 404 page (Hosting egress). Files with a
 * dot skip the SPA rewrite, so any other missing file gets our own small 404.html instead.
 */
describe('root files that browsers and bots ask for', () => {
  const publicDir = resolve(cwd, 'public');

  it('serves /favicon.ico: the 32 px tab icon wrapped as an ICO', () => {
    const ico = readFileSync(resolve(publicDir, 'favicon.ico'));
    const png = readFileSync(resolve(brand, 'icons/favicon-32.png'));
    // ICONDIR: reserved 0, type 1 (icon), one image; the entry says 32 x 32 at offset 22.
    expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 1, 0]);
    expect([ico[6], ico[7]]).toEqual([32, 32]);
    expect(ico.length).toBe(22 + png.length);
    expect([...ico.subarray(22)]).toEqual([...png]);
  });

  it('serves /robots.txt: the site may be crawled, the API may not', () => {
    const robots = readFileSync(resolve(publicDir, 'robots.txt'), 'utf8');
    expect(robots).toMatch(/^User-agent: \*$/m);
    expect(robots).toMatch(/^Disallow: \/api\/$/m);
    // Never the whole site, and never /invite: link-preview bots that obey robots.txt (X/Twitter)
    // need the invite cards (ADR-018).
    expect(robots).not.toMatch(/^Disallow: \/\s*$/m);
    expect(robots).not.toMatch(/^Disallow: \/invite/m);
  });

  it('has a small 404.html of its own: no scripts, no styles, no fonts, never "AU"', () => {
    const page = readFileSync(resolve(publicDir, '404.html'), 'utf8');
    expect(page.length).toBeLessThan(1024);
    expect(page).toContain('<title>Page not found · Ahmedabad University Sports Booking</title>');
    expect(page).toContain('href="/"');
    expect(page).not.toMatch(/<script|<style|<link|style=|https?:\/\//i);
    expect(page.replace(/<[^>]*>/g, ' ')).not.toMatch(AU_WORD);
  });
});
