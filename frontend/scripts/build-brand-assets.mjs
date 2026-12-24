// Builds the app icon set from Ahmedabad University's official mark (owner's decision of
// 22 Dec 2026, ADR-020): the full-colour mark on white, the same as the logo on ahduni.edu.in.
//
//   source  scripts/brand/ahmedabad-university-mark.png   the mark, cut from the official logo
//   -> src/assets/brand/icon.svg        the favicon (a 64 px PNG inside an SVG wrapper)
//   -> src/assets/brand/icons/*.png     PNG favicon, Apple touch icon and PWA icons
//   -> public/favicon.ico               the 32 px PNG wrapped as an ICO (browsers and bots ask for it)
//
// Run `pnpm brand:build` only after replacing the source mark (for example with a larger
// original from the University), and commit the output. Not a CI check: PNG bytes can differ
// between libvips builds, so a byte comparison would be flaky.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'brand/ahmedabad-university-mark.png');
const outDir = join(here, '../src/assets/brand');
const iconDir = join(outDir, 'icons');
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };

/** Opaque PNG: the mark at `ratio` of the side, centred on white (iOS paints transparency black). */
async function png(size, ratio) {
  const inner = Math.round(size * ratio);
  const mark = await sharp(source)
    .trim()
    .resize(inner, inner, { fit: 'contain', background: { ...WHITE, alpha: 0 } })
    .toBuffer();
  const pad = Math.floor((size - inner) / 2);
  return sharp(mark)
    .extend({
      top: pad,
      left: pad,
      bottom: size - inner - pad,
      right: size - inner - pad,
      background: WHITE,
    })
    .flatten({ background: WHITE })
    .png({ compressionLevel: 9, effort: 10 })
    .toBuffer();
}

// Padding: `any` icons use most of the canvas; maskable icons keep the mark inside the 80%
// circle Android may crop to; the Apple icon is rounded by iOS so it gets modest padding.
const rasters = [
  ['favicon-32.png', 32, 0.9],
  ['apple-touch-icon.png', 180, 0.76],
  ['icon-192.png', 192, 0.76],
  ['icon-512.png', 512, 0.76],
  ['icon-maskable-512.png', 512, 0.56],
];

mkdirSync(iconDir, { recursive: true });
const favicon64 = (await png(64, 0.9)).toString('base64');
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  `<image width="64" height="64" href="data:image/png;base64,${favicon64}"/></svg>`;
const outputs = [[join(outDir, 'icon.svg'), Buffer.from(svg)]];
for (const [name, size, ratio] of rasters)
  outputs.push([join(iconDir, name), await png(size, ratio)]);
// /favicon.ico: an ICO holding the 32 px PNG as it is (one ICONDIR, one 16-byte entry, the PNG).
const favicon32 = outputs.find(([path]) => path.endsWith('favicon-32.png'))[1];
const icoHeader = Buffer.alloc(22);
icoHeader.writeUInt16LE(1, 2); // type: icon
icoHeader.writeUInt16LE(1, 4); // one image
icoHeader.writeUInt8(32, 6); // width
icoHeader.writeUInt8(32, 7); // height
icoHeader.writeUInt16LE(1, 10); // colour planes
icoHeader.writeUInt16LE(32, 12); // bits per pixel
icoHeader.writeUInt32LE(favicon32.length, 14);
icoHeader.writeUInt32LE(22, 18); // the PNG starts after the header
outputs.push([join(here, '../public/favicon.ico'), Buffer.concat([icoHeader, favicon32])]);
for (const [path, bytes] of outputs) writeFileSync(path, bytes);
const total = outputs.reduce((sum, [, bytes]) => sum + bytes.length, 0);
console.log(
  `Wrote ${outputs.length} files (${(total / 1024).toFixed(1)} KB) to src/assets/brand and public.`,
);
