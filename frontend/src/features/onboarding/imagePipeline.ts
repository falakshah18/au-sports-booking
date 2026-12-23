/**
 * Client-side preparation of one ID card photo before upload (ADR-006, components.md
 * `<IdPhotoTile>`). Photos are handled one at a time to save memory on low-end phones.
 *
 * 1. Over 25 MB: refuse.
 * 2. HEIC/HEIF: `heic2any` → JPEG at quality 0.9 (not in production builds, see below). Without
 *    a JPEG, a file of 5 MB or less is uploaded as it is (the server converts it with
 *    `pillow-heif`) and step 3 is skipped; a bigger one goes to step 3, which works where the
 *    browser decodes HEIC itself (Safari) and otherwise ends in the unreadable message.
 * 3. `browser-image-compression` (max 1 MB, 2000 px, JPEG), skipped for JPEG/WebP that are already
 *    ≤ 1 MB and ≤ 2000 px.
 * 4. Final check: JPEG, PNG, WebP or an unconverted HEIC/HEIF, and ≤ 5 MB (the API limit).
 *
 * Since 23 Dec 2026 (raters: a 1x1 PNG and a cut-off JPEG were marked "Added" and sent) a JPEG
 * whose bytes stop before its end marker is refused before the browser can paint the missing part
 * grey and re-encode it, and a photo under 400 px on its short side is refused as too small to
 * read (the API refuses both too).
 *
 * Both libraries are loaded with `import()` only when a photo is picked, never in the initial bundle.
 */
import { readImageSize } from './imageSize';

export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** api-design.md: max 5 MB per photo. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const SKIP_COMPRESSION_BYTES = 1024 * 1024;
export const MAX_EDGE_PX = 2000;

/** The API's minimum (MIN_SHORT_SIDE_PIXELS in id_card_images.py). */
export const MIN_SHORT_SIDE_PX = 400;

export const TOO_BIG_MESSAGE = 'This photo is too big. Take a new photo with your phone camera.';
export const TOO_SMALL_MESSAGE =
  'This photo is too small to read. Take it again with your phone camera, close to the card.';
export const UNREADABLE_MESSAGE =
  "This photo couldn't be read. Take it again, or choose a JPEG or PNG.";

const DIRECT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const HEIC_TYPES = ['image/heic', 'image/heif'];

/** A problem the student can fix by choosing or taking another photo; the message is the tile copy. */
export class PhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhotoError';
  }
}

/** HEIC/HEIF by MIME type, or by `.heic` / `.heif` name when the browser gives no type. */
export function isHeic(file: Pick<File, 'type' | 'name'>): boolean {
  const type = file.type.toLowerCase();
  if (HEIC_TYPES.includes(type)) return true;
  return type === '' && /\.(heic|heif)$/i.test(file.name);
}

function heicMimeFor(file: File): string {
  return /\.heif$/i.test(file.name) || file.type.toLowerCase() === 'image/heif'
    ? 'image/heif'
    : 'image/heic';
}

/**
 * heic2any decodes in a Blob worker whose emscripten code calls `new Function`. A Blob worker
 * inherits the page's Content-Security-Policy, and nginx serves every production build with one
 * that never allows 'unsafe-eval' (#31, security.md): there the worker dies at start-up and
 * heic2any's promise never settles. So production builds never load it (the bundle then has no
 * heic2any chunk, which `pnpm check:dist` asserts); `pnpm dev` has no CSP and still converts.
 */
async function heicToJpegOutsideProduction(file: File): Promise<File | null> {
  if (import.meta.env.PROD) return null;
  try {
    return await heicToJpeg(file);
  } catch {
    return null;
  }
}

async function heicToJpeg(file: File): Promise<File> {
  const { default: heic2any } = await import('heic2any');
  const result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
  const blob = Array.isArray(result) ? result[0] : result;
  return new File([blob], file.name.replace(/\.(heic|heif)$/i, '') + '.jpg', {
    type: 'image/jpeg',
  });
}

async function compress(file: File): Promise<File> {
  const { default: imageCompression } = await import('browser-image-compression');
  // Its worker fetches the library from jsDelivr by default, which the CSP (and ADR-010) forbid;
  // serve the same file from our own /assets/ (absolute, because a blob worker has no base URL).
  const { default: libUrl } =
    await import('browser-image-compression/dist/browser-image-compression.js?url');
  return imageCompression(file, {
    libURL: new URL(libUrl, window.location.origin).href,
    maxSizeMB: 1,
    maxWidthOrHeight: MAX_EDGE_PX,
    useWebWorker: true,
    fileType: 'image/jpeg',
    initialQuality: 0.85,
  });
}

/**
 * False for a JPEG whose bytes end before its end-of-image marker (a cut-off download or copy).
 * Walks the marker segments (skipping each segment's length, so an EXIF thumbnail's own end
 * marker does not count) and the scan data; anything after the end (phone trailers) is ignored.
 * Bytes that are not a JPEG at all return true: the decoder decides about those.
 */
export function jpegIsComplete(bytes: Uint8Array): boolean {
  const n = bytes.length;
  if (n < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return true;
  let i = 2;
  while (i < n) {
    if (bytes[i] !== 0xff) {
      i += 1; // a stray byte between segments
      continue;
    }
    while (i < n && bytes[i] === 0xff) i += 1; // fill bytes
    if (i >= n) return false;
    const marker = bytes[i];
    i += 1;
    if (marker === 0xd9) return true; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // no length
    if (i + 1 >= n) return false;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2) return false;
    i += length;
    if (marker !== 0xda) continue;
    // Scan data: runs until a marker that is not a stuffed 0x00, a restart or fill.
    for (;;) {
      const ff = bytes.indexOf(0xff, i);
      if (ff === -1 || ff + 1 >= n) return false;
      const next = bytes[ff + 1];
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
        i = ff + (next === 0xff ? 1 : 2);
        continue;
      }
      i = ff;
      break;
    }
  }
  return false;
}

async function isCutOffJpeg(file: File): Promise<boolean> {
  if (typeof file.arrayBuffer !== 'function') return false;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return !jpegIsComplete(bytes);
}

async function canSkipCompression(file: File): Promise<boolean> {
  const type = file.type.toLowerCase();
  if (type !== 'image/jpeg' && type !== 'image/webp') return false;
  if (file.size > SKIP_COMPRESSION_BYTES) return false;
  const size = await readImageSize(file);
  return size !== null && size.width <= MAX_EDGE_PX && size.height <= MAX_EDGE_PX;
}

/**
 * Turn the picked file into the file we upload. Throws `PhotoError` with the tile's plain-English
 * copy; a HEIC that `heic2any` can't convert (and is ≤ 5 MB) is returned unconverted instead.
 */
export async function prepareIdPhoto(file: File): Promise<File> {
  if (file.size > MAX_INPUT_BYTES) throw new PhotoError(TOO_BIG_MESSAGE);

  let current = file;
  if (isHeic(file)) {
    const jpeg = await heicToJpegOutsideProduction(file);
    // Make sure an unconverted HEIC carries a HEIC type.
    const original = new File([file], file.name, { type: heicMimeFor(file) });
    if (jpeg) current = jpeg;
    // The server converts it with pillow-heif.
    else if (file.size <= MAX_UPLOAD_BYTES) return original;
    // Too big to send as it is: only a browser that decodes HEIC itself can shrink it below.
    else current = original;
  }

  // A cut-off JPEG would be painted grey where its data stops and re-encoded as a whole one.
  if (await isCutOffJpeg(current)) throw new PhotoError(UNREADABLE_MESSAGE);

  if (!(await canSkipCompression(current))) {
    try {
      current = await compress(current);
    } catch {
      throw new PhotoError(UNREADABLE_MESSAGE);
    }
  }

  if (!DIRECT_TYPES.includes(current.type.toLowerCase()) || current.size > MAX_UPLOAD_BYTES) {
    throw new PhotoError(UNREADABLE_MESSAGE);
  }
  const size = await readImageSize(current);
  if (size && Math.min(size.width, size.height) < MIN_SHORT_SIDE_PX) {
    throw new PhotoError(TOO_SMALL_MESSAGE);
  }
  return current;
}
