import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isHeic,
  jpegIsComplete,
  MAX_INPUT_BYTES,
  MAX_UPLOAD_BYTES,
  PhotoError,
  prepareIdPhoto,
  TOO_BIG_MESSAGE,
  TOO_SMALL_MESSAGE,
  UNREADABLE_MESSAGE,
} from './imagePipeline';

const heic2any = vi.hoisted(() => vi.fn());
const imageCompression = vi.hoisted(() => vi.fn());
const readImageSize = vi.hoisted(() => vi.fn());

vi.mock('heic2any', () => ({ default: heic2any }));
vi.mock('browser-image-compression', () => ({ default: imageCompression }));
vi.mock('./imageSize', () => ({ readImageSize }));

const MB = 1024 * 1024;
const file = (name: string, type: string, bytes = 1000) =>
  new File([new Uint8Array(bytes)], name, { type });

beforeEach(() => {
  heic2any.mockReset();
  imageCompression.mockReset();
  readImageSize.mockReset();
  readImageSize.mockResolvedValue({ width: 1200, height: 800 });
  imageCompression.mockImplementation((f: File) =>
    Promise.resolve(new File([new Uint8Array(500)], f.name, { type: 'image/jpeg' })),
  );
});

describe('isHeic', () => {
  it('detects HEIC and HEIF by MIME type', () => {
    expect(isHeic(file('a.bin', 'image/heic'))).toBe(true);
    expect(isHeic(file('a.bin', 'image/HEIF'))).toBe(true);
    expect(isHeic(file('a.jpg', 'image/jpeg'))).toBe(false);
  });

  it('falls back to the file name when the browser gives no type', () => {
    expect(isHeic(file('IMG_1.HEIC', ''))).toBe(true);
    expect(isHeic(file('IMG_1.heif', ''))).toBe(true);
    expect(isHeic(file('IMG_1.png', ''))).toBe(false);
  });
});

describe('prepareIdPhoto', () => {
  it('refuses inputs over 25 MB without loading anything', async () => {
    const big = file('big.jpg', 'image/jpeg', 10);
    Object.defineProperty(big, 'size', { value: MAX_INPUT_BYTES + 1 });
    await expect(prepareIdPhoto(big)).rejects.toThrow(new PhotoError(TOO_BIG_MESSAGE));
    expect(imageCompression).not.toHaveBeenCalled();
  });

  it('converts HEIC to JPEG at quality 0.9, then compresses', async () => {
    heic2any.mockResolvedValue(new Blob([new Uint8Array(3 * MB)], { type: 'image/jpeg' }));
    const out = await prepareIdPhoto(file('IMG_1.HEIC', '', 4 * MB));
    expect(heic2any).toHaveBeenCalledWith(
      expect.objectContaining({ toType: 'image/jpeg', quality: 0.9 }),
    );
    expect(imageCompression).toHaveBeenCalledWith(expect.objectContaining({ name: 'IMG_1.jpg' }), {
      libURL: expect.stringContaining(window.location.origin) as string,
      maxSizeMB: 1,
      maxWidthOrHeight: 2000,
      useWebWorker: true,
      fileType: 'image/jpeg',
      initialQuality: 0.85,
    });
    expect(out.type).toBe('image/jpeg');
  });

  it('uploads the original HEIC when heic2any fails on 5 MB or less', async () => {
    heic2any.mockRejectedValue(new Error('ERR_LIBHEIF'));
    const out = await prepareIdPhoto(file('IMG_2.heic', '', 5 * MB));
    expect(imageCompression).not.toHaveBeenCalled();
    expect(out.name).toBe('IMG_2.heic');
    expect(out.type).toBe('image/heic');
    expect(out.size).toBe(5 * MB);
  });

  it('shows an error when heic2any and the browser both fail on a HEIC over 5 MB', async () => {
    heic2any.mockRejectedValue(new Error('ERR_LIBHEIF'));
    imageCompression.mockRejectedValue(new Error('cannot decode HEIC'));
    await expect(prepareIdPhoto(file('IMG_3.heic', 'image/heic', 6 * MB))).rejects.toThrow(
      UNREADABLE_MESSAGE,
    );
    // The browser's own decoder (Safari reads HEIC) was the last try before the error.
    expect(imageCompression).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'image/heic' }),
      expect.anything(),
    );
  });

  describe('in a production build (served with the CSP, #31)', () => {
    // heic2any decodes in a Blob worker that calls `new Function`; the worker inherits the page's
    // CSP (no 'unsafe-eval'), dies at start-up and heic2any's promise never settles.
    beforeEach(() => vi.stubEnv('PROD', true));
    afterEach(() => vi.unstubAllEnvs());

    it('never loads heic2any and uploads a HEIC of 5 MB or less as it is', async () => {
      const out = await prepareIdPhoto(file('IMG_6.HEIC', '', 5 * MB));
      expect(heic2any).not.toHaveBeenCalled();
      expect(imageCompression).not.toHaveBeenCalled();
      expect(out).toMatchObject({ name: 'IMG_6.HEIC', type: 'image/heic', size: 5 * MB });
    });

    it("shrinks a bigger HEIC with the browser's own decoder (Safari) into a JPEG", async () => {
      const out = await prepareIdPhoto(file('IMG_7.heic', 'image/heic', 9 * MB));
      expect(heic2any).not.toHaveBeenCalled();
      expect(imageCompression).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'IMG_7.heic', type: 'image/heic' }),
        expect.objectContaining({ fileType: 'image/jpeg', maxSizeMB: 1 }),
      );
      expect(out.type).toBe('image/jpeg');
    });

    it('calls a bigger HEIC unreadable when the browser cannot decode it either', async () => {
      imageCompression.mockRejectedValue(new Error('cannot decode HEIC'));
      await expect(prepareIdPhoto(file('IMG_8.heif', '', 6 * MB))).rejects.toThrow(
        new PhotoError(UNREADABLE_MESSAGE),
      );
      expect(heic2any).not.toHaveBeenCalled();
    });

    it('still compresses JPEG, PNG and WebP as before', async () => {
      await prepareIdPhoto(file('a.png', 'image/png'));
      expect(imageCompression).toHaveBeenCalledOnce();
    });
  });

  it('skips compression for a small JPEG or WebP within 2000 px', async () => {
    const jpeg = file('a.jpg', 'image/jpeg', MB);
    expect(await prepareIdPhoto(jpeg)).toBe(jpeg);
    const webp = file('a.webp', 'image/webp', 1000);
    expect(await prepareIdPhoto(webp)).toBe(webp);
    expect(imageCompression).not.toHaveBeenCalled();
  });

  it('compresses when the image is over 1 MB, over 2000 px, or a PNG', async () => {
    await prepareIdPhoto(file('a.jpg', 'image/jpeg', MB + 1));
    readImageSize.mockResolvedValue({ width: 4000, height: 3000 });
    await prepareIdPhoto(file('b.jpg', 'image/jpeg', 1000));
    readImageSize.mockResolvedValue({ width: 900, height: 900 });
    await prepareIdPhoto(file('c.png', 'image/png', 1000));
    expect(imageCompression).toHaveBeenCalledTimes(3);
  });

  it('reports an unreadable photo when decoding or compressing fails', async () => {
    imageCompression.mockRejectedValue(new Error('decode'));
    await expect(prepareIdPhoto(file('a.png', 'image/png'))).rejects.toThrow(UNREADABLE_MESSAGE);
    readImageSize.mockResolvedValue(null);
    await expect(prepareIdPhoto(file('a.jpg', 'image/jpeg'))).rejects.toThrow(UNREADABLE_MESSAGE);
  });

  it('rejects a result that is still over 5 MB or not an allowed type', async () => {
    imageCompression.mockResolvedValueOnce(
      new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' }),
    );
    const huge = file('a.png', 'image/png', 1000);
    const oversized = new File([new Uint8Array(1)], 'x.jpg', { type: 'image/jpeg' });
    Object.defineProperty(oversized, 'size', { value: MAX_UPLOAD_BYTES + 1 });
    imageCompression.mockReset();
    imageCompression.mockResolvedValueOnce(oversized);
    await expect(prepareIdPhoto(huge)).rejects.toThrow(UNREADABLE_MESSAGE);

    imageCompression.mockResolvedValueOnce(
      new File([new Uint8Array(1)], 'a.gif', { type: 'image/gif' }),
    );
    await expect(prepareIdPhoto(file('a.gif', 'image/gif'))).rejects.toThrow(UNREADABLE_MESSAGE);
  });

  it('accepts an input of exactly 25 MB (only bigger is refused)', async () => {
    const edge = file('edge.jpg', 'image/jpeg', 10);
    Object.defineProperty(edge, 'size', { value: MAX_INPUT_BYTES });
    await expect(prepareIdPhoto(edge)).resolves.toMatchObject({ type: 'image/jpeg' });
    expect(imageCompression).toHaveBeenCalledOnce();
  });

  it('never loads heic2any for a JPEG, PNG or WebP', async () => {
    await prepareIdPhoto(file('a.jpg', 'image/jpeg'));
    await prepareIdPhoto(file('a.png', 'image/png'));
    await prepareIdPhoto(file('a.webp', 'image/webp'));
    expect(heic2any).not.toHaveBeenCalled();
  });

  it('keeps a HEIF fallback typed image/heif, by MIME type or by name', async () => {
    heic2any.mockRejectedValue(new Error('ERR_LIBHEIF'));
    await expect(prepareIdPhoto(file('scan.bin', 'image/heif'))).resolves.toMatchObject({
      type: 'image/heif',
    });
    await expect(prepareIdPhoto(file('IMG_4.HEIF', ''))).resolves.toMatchObject({
      type: 'image/heif',
      name: 'IMG_4.HEIF',
    });
    await expect(prepareIdPhoto(file('IMG_5.HEIC', ''))).resolves.toMatchObject({
      type: 'image/heic',
    });
  });

  it('uses the first image when heic2any returns several', async () => {
    const first = new Blob([new Uint8Array(10)], { type: 'image/jpeg' });
    const second = new Blob([new Uint8Array(20)], { type: 'image/jpeg' });
    heic2any.mockResolvedValue([first, second]);
    readImageSize.mockResolvedValue({ width: 800, height: 600 });
    const out = await prepareIdPhoto(file('burst.heic', 'image/heic', 2 * MB));
    expect(out.size).toBe(10);
    expect(out.name).toBe('burst.jpg');
  });

  it('only falls back to the name when the browser gives no type at all', () => {
    expect(isHeic(file('IMG_1.heic', 'application/octet-stream'))).toBe(false);
    expect(isHeic(file('IMG_1.heic.jpg', ''))).toBe(false);
    expect(isHeic(file('heic', ''))).toBe(false);
  });

  it('accepts a final photo of exactly 5 MB', async () => {
    const edge = new File([new Uint8Array(1)], 'x.jpg', { type: 'image/jpeg' });
    Object.defineProperty(edge, 'size', { value: MAX_UPLOAD_BYTES });
    imageCompression.mockResolvedValueOnce(edge);
    await expect(prepareIdPhoto(file('a.png', 'image/png'))).resolves.toBe(edge);
  });

  it('refuses a file that is not an image at all (picker bypassed)', async () => {
    imageCompression.mockRejectedValue(new Error('not an image'));
    readImageSize.mockResolvedValue(null);
    for (const picked of [
      file('id.pdf', 'application/pdf'),
      file('id.svg', 'image/svg+xml'),
      file('empty.jpg', 'image/jpeg', 0),
    ]) {
      await expect(prepareIdPhoto(picked)).rejects.toThrow(new PhotoError(UNREADABLE_MESSAGE));
    }
  });
});

/** A minimal JPEG-shaped byte string: SOI, an APP0 segment, SOS with scan data, EOI. */
function jpegBytes({ thumbnail = false, trailer = 0 } = {}): Uint8Array<ArrayBuffer> {
  const parts: number[] = [0xff, 0xd8];
  // APP1 holding an EXIF thumbnail with its own SOI/EOI inside the segment.
  if (thumbnail) parts.push(0xff, 0xe1, 0x00, 0x08, 0xff, 0xd8, 0x11, 0x22, 0xff, 0xd9);
  parts.push(0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46); // APP0 "JFIF"
  parts.push(0xff, 0xda, 0x00, 0x04, 0x01, 0x00); // SOS header
  parts.push(0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a); // scan data, stuffing, RST0
  parts.push(0xff, 0xd9); // EOI
  for (let index = 0; index < trailer; index += 1) parts.push(0x42);
  return new Uint8Array(parts);
}

/*
 * Raters, 22 Dec 2026: a 1x1 PNG and a cut-off JPEG were marked "Added" and sent to the Sports
 * Office. The browser paints a cut-off JPEG grey and the compressor re-encodes it as a whole one,
 * so the server cannot tell; check the bytes before that, and the size after.
 */
describe('cut-off and tiny photos', () => {
  it('jpegIsComplete: a whole JPEG, one with a thumbnail and one with a phone trailer pass', () => {
    expect(jpegIsComplete(jpegBytes())).toBe(true);
    expect(jpegIsComplete(jpegBytes({ thumbnail: true }))).toBe(true);
    expect(jpegIsComplete(jpegBytes({ trailer: 64 }))).toBe(true);
  });

  it('jpegIsComplete: cut anywhere before the end marker fails, even with a thumbnail', () => {
    const whole = jpegBytes({ thumbnail: true });
    for (let cut = 3; cut < whole.length - 1; cut += 1) {
      expect(jpegIsComplete(whole.slice(0, cut))).toBe(false);
    }
    // Missing only the final FF D9.
    expect(jpegIsComplete(whole.slice(0, -2))).toBe(false);
  });

  it('jpegIsComplete: bytes that are not a JPEG are left to the decoder', () => {
    expect(jpegIsComplete(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(jpegIsComplete(new Uint8Array(0))).toBe(true);
  });

  it('jpegIsComplete survives junk: a zero length, a length past the end, endless fill', () => {
    expect(jpegIsComplete(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]))).toBe(false);
    expect(jpegIsComplete(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]))).toBe(false);
    expect(
      jpegIsComplete(new Uint8Array([0xff, 0xd8, ...new Array<number>(5000).fill(0xff)])),
    ).toBe(false);
  });

  it('refuses a cut-off JPEG before compressing or sending it', async () => {
    const whole = jpegBytes();
    const cut = new File([whole.slice(0, whole.length - 4)], 'cut.jpg', { type: 'image/jpeg' });
    await expect(prepareIdPhoto(cut)).rejects.toThrow(new PhotoError(UNREADABLE_MESSAGE));
    expect(imageCompression).not.toHaveBeenCalled();
    const ok = new File([whole], 'ok.jpg', { type: 'image/jpeg' });
    await expect(prepareIdPhoto(ok)).resolves.toBe(ok);
  });

  it('refuses a photo under 400 px on its short side as too small to read', async () => {
    readImageSize.mockResolvedValue({ width: 1, height: 1 });
    await expect(prepareIdPhoto(file('dot.png', 'image/png'))).rejects.toThrow(
      new PhotoError(TOO_SMALL_MESSAGE),
    );
    readImageSize.mockResolvedValue({ width: 1600, height: 399 });
    await expect(prepareIdPhoto(file('thin.jpg', 'image/jpeg'))).rejects.toThrow(TOO_SMALL_MESSAGE);
    readImageSize.mockResolvedValue({ width: 640, height: 400 });
    await expect(prepareIdPhoto(file('edge.jpg', 'image/jpeg'))).resolves.toBeInstanceOf(File);
  });
});
