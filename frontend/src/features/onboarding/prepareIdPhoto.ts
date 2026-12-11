/**
 * Client-side preparation of an ID card photo before upload (ADR-006, components.md
 * `<IdPhotoTile>`): HEIC/HEIF → JPEG with `heic2any`, then resize to max 1600 px on the long edge
 * at ~0.8 quality with `browser-image-compression`. Both libraries are lazy-loaded so they only
 * download on the photos step. The server re-encodes to WebP anyway; this just makes 3–12 MB
 * phone photos upload quickly and stay under the 5 MB limit.
 *
 * CSP notes: `useWebWorker: false` because the library's worker loads its script from a CDN,
 * which our CSP forbids. heic2any runs its decoder in a `blob:` worker (needs `worker-src blob:`).
 */
import type { IdCardSide } from '@/lib/api/types';

/** api-design.md: max 5 MB per photo. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_EDGE_PX = 1600;
const QUALITY = 0.8;

const DIRECT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const HEIC_TYPES = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'];

/** A problem the student can fix by choosing or taking another photo. */
export class PhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhotoError';
  }
}

/** HEIC files often arrive with an empty MIME type, so look at the name too. */
export function isHeic(file: File): boolean {
  return HEIC_TYPES.includes(file.type.toLowerCase()) || /\.(heic|heif)$/i.test(file.name);
}

export function isAcceptedPhoto(file: File): boolean {
  return isHeic(file) || DIRECT_TYPES.includes(file.type.toLowerCase());
}

async function heicToJpeg(file: File): Promise<Blob> {
  const { default: heic2any } = await import('heic2any');
  const result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
  return Array.isArray(result) ? result[0] : result;
}

async function compress(source: Blob, side: IdCardSide): Promise<Blob> {
  const { default: imageCompression } = await import('browser-image-compression');
  const input =
    source instanceof File
      ? source
      : new File([source], `${side}.jpg`, { type: source.type || 'image/jpeg' });
  return imageCompression(input, {
    maxWidthOrHeight: MAX_EDGE_PX,
    initialQuality: QUALITY,
    maxSizeMB: 1,
    fileType: 'image/jpeg',
    useWebWorker: false,
  });
}

/** Turn the picked file into the blob we upload. Throws `PhotoError` with plain-English copy. */
export async function prepareIdPhoto(file: File, side: IdCardSide): Promise<Blob> {
  if (!isAcceptedPhoto(file)) {
    throw new PhotoError("This file isn't a photo we can use. Choose a JPEG, PNG or HEIC photo.");
  }

  const heic = isHeic(file);
  let source: Blob = file;
  if (heic) {
    try {
      source = await heicToJpeg(file);
    } catch {
      throw new PhotoError("We couldn't open this iPhone photo. Please take it again.");
    }
  }

  let prepared: Blob;
  try {
    prepared = await compress(source, side);
  } catch {
    // Very old browsers can't resize: send the photo as it is if the server would take it.
    if (!heic && file.size <= MAX_UPLOAD_BYTES) return file;
    throw new PhotoError("We couldn't read this photo. Please take it again.");
  }

  if (prepared.size > MAX_UPLOAD_BYTES) {
    throw new PhotoError('This photo is too big to send. Please take it again.');
  }
  return prepared;
}
