// Builds everything the app needs from the official AU logo vectors.
//
//   docs/02-design/assets/brand/*.svg  (official, never edited by hand)
//     -> src/assets/brand/*.svg        optimized logos the UI imports
//     -> src/assets/brand/icons/*.png  favicon, Apple touch icon and PWA icons
//
// Run `pnpm brand:build` after the official logos change, and commit the output. (Not a CI check:
// PNG bytes can differ between libvips builds, so a byte comparison would be flaky.)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { optimize } from 'svgo';

const here = dirname(fileURLToPath(import.meta.url));
const officialDir = join(here, '../../docs/02-design/assets/brand');
const outDir = join(here, '../src/assets/brand');
const iconDir = join(outDir, 'icons');

const AU_RED = '#801214';
/** Files to write: [absolute path, bytes]. */
const outputs = [];

// 1. Optimized logos. Only path data is shortened (2 decimals is far below 1 px at any size the
//    app draws); colours and geometry are unchanged. The `viewBox` is kept so they still scale.
const svgs = readdirSync(officialDir).filter((name) => name.endsWith('.svg'));
const optimized = new Map();
for (const name of svgs) {
  const { data } = optimize(readFileSync(join(officialDir, name), 'utf8'), {
    multipass: true,
    plugins: [
      'preset-default',
      // The `width`/`height` attributes duplicate the viewBox; `<img width height>` sets the size.
      'removeDimensions',
      {
        name: 'convertPathData',
        params: { floatPrecision: 2, noSpaceAfterFlags: true },
      },
    ],
  });
  optimized.set(name, data);
  outputs.push([join(outDir, name), Buffer.from(data)]);
}

// 2. Raster icons. The mark is drawn from the official white reversal on AU Red, as the brand
//    rules require; the PNGs are opaque because iOS paints transparency black.
const whiteMark = optimized.get('au-mark-white.svg');
if (!whiteMark) throw new Error('au-mark-white.svg is missing from the official brand folder');

/** Opaque AU-red square with the white mark taking `markRatio` of the side. */
async function icon(size, markRatio) {
  const markSize = Math.round(size * markRatio);
  const mark = await sharp(Buffer.from(whiteMark), { density: 576 })
    .resize(markSize, markSize)
    .png()
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 3, background: AU_RED },
  })
    .composite([{ input: mark, gravity: 'centre' }])
    .png({ palette: true, colours: 16, compressionLevel: 9, effort: 10 })
    .toBuffer();
}

// Padding: `any` icons use most of the canvas; maskable icons keep the mark inside the 80%
// circle Android may crop to; the Apple icon is rounded by iOS so it gets modest padding.
const rasters = [
  ['favicon-32.png', 32, 0.78],
  ['apple-touch-icon.png', 180, 0.62],
  ['icon-192.png', 192, 0.7],
  ['icon-512.png', 512, 0.7],
  ['icon-maskable-512.png', 512, 0.5],
];
for (const [name, size, ratio] of rasters) {
  outputs.push([join(iconDir, name), await icon(size, ratio)]);
}

mkdirSync(iconDir, { recursive: true });
for (const [path, bytes] of outputs) writeFileSync(path, bytes);
const total = outputs.reduce((sum, [, bytes]) => sum + bytes.length, 0);
console.log(`Wrote ${outputs.length} files (${(total / 1024).toFixed(1)} KB) to src/assets/brand.`);
