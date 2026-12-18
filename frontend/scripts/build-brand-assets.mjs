// Builds the neutral app icon set. There is no AU logo anywhere in the app (decision of 17 Dec
// 2026, #107): the icon is the Lucide "calendar-plus" glyph in white on AU Red.
//
//   -> src/assets/brand/icon.svg        the favicon (rounded square)
//   -> src/assets/brand/icons/*.png     PNG favicon, Apple touch icon and PWA icons
//
// Run `pnpm brand:build` after changing the glyph or colour, and commit the output. (Not a CI
// check: PNG bytes can differ between libvips builds, so a byte comparison would be flaky.)
// The glyph paths are Lucide's `calendar-plus` (ISC licence, https://lucide.dev), the same icon
// the app already ships through `lucide-react`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '../src/assets/brand');
const iconDir = join(outDir, 'icons');

const AU_RED = '#801214';
const GLYPH = [
  'M16 18h6',
  'M16 2v3',
  'M19 15v6',
  'M21 11.5V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8.3',
  'M3 9h18',
  'M8 2v3',
];

/** An SVG of `size` px: AU Red square (rounded by `radius`) with the glyph at `ratio` of the side. */
function iconSvg(size, ratio, radius = 0) {
  const scale = (size * ratio) / 24;
  const offset = (size - size * ratio) / 2;
  const paths = GLYPH.map((d) => `<path d="${d}"/>`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${radius}" fill="${AU_RED}"/>` +
    `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#fff" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`
  );
}

/** Opaque PNG: iOS paints transparency black, and Android masks maskable icons itself. */
function png(size, ratio) {
  return sharp(Buffer.from(iconSvg(size, ratio)), { density: 144 })
    .resize(size, size)
    .flatten({ background: AU_RED })
    .png({ palette: true, colours: 8, compressionLevel: 9, effort: 10 })
    .toBuffer();
}

// Padding: `any` icons use most of the canvas; maskable icons keep the glyph inside the 80%
// circle Android may crop to; the Apple icon is rounded by iOS so it gets modest padding.
const rasters = [
  ['favicon-32.png', 32, 0.68],
  ['apple-touch-icon.png', 180, 0.56],
  ['icon-192.png', 192, 0.62],
  ['icon-512.png', 512, 0.62],
  ['icon-maskable-512.png', 512, 0.46],
];

mkdirSync(iconDir, { recursive: true });
const outputs = [[join(outDir, 'icon.svg'), Buffer.from(iconSvg(32, 0.68, 6))]];
for (const [name, size, ratio] of rasters)
  outputs.push([join(iconDir, name), await png(size, ratio)]);
for (const [path, bytes] of outputs) writeFileSync(path, bytes);
const total = outputs.reduce((sum, [, bytes]) => sum + bytes.length, 0);
console.log(`Wrote ${outputs.length} files (${(total / 1024).toFixed(1)} KB) to src/assets/brand.`);
