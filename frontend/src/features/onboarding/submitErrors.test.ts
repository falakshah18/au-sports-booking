import { describe, expect, it } from 'vitest';
import { ApiError, parseErrorResponse } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import { TOO_BIG_MESSAGE } from './imagePipeline';
import { CONNECTION_MESSAGE, mapSubmitError } from './submitErrors';

describe('mapSubmitError', () => {
  it('puts file errors on the tiles, on the side the server names, with its words', () => {
    // The server's sentence names the side and what to do (raters, 22 Dec 2026: the generic
    // "JPEG, PNG or WebP under 5 MB" blamed the size and left out HEIC).
    expect(
      mapSubmitError(new ApiError(400, 'INVALID_ID_CARD_FILE', 'The back photo is not an image.')),
    ).toEqual({
      kind: 'photos',
      sides: ['back'],
      message: 'The back photo is not an image.',
    });
    expect(mapSubmitError(new ApiError(400, 'INVALID_ID_CARD_FILE', ''))).toEqual({
      kind: 'photos',
      sides: ['front', 'back'],
      message: 'Please send a JPEG, PNG, WebP or HEIC photo under 5 MB.',
    });
    expect(mapSubmitError(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'x'))).toMatchObject({
      kind: 'photos',
      sides: ['front', 'back'],
    });
  });

  it('shows INVALID_ONBOARDING on the photos page with the server message (no details step)', () => {
    expect(
      mapSubmitError(new ApiError(400, 'INVALID_ONBOARDING', 'Your ID is already approved.')),
    ).toEqual({ kind: 'other', message: 'Your ID is already approved.' });
  });

  it('treats a timeout or no network as a connection problem', () => {
    for (const code of ['TIMEOUT', 'NETWORK_ERROR']) {
      expect(mapSubmitError(new ApiError(0, code, 'x'))).toEqual({
        kind: 'connection',
        message: CONNECTION_MESSAGE,
      });
    }
  });

  it('uses the shared copy for the rest, including rate limits', () => {
    expect(mapSubmitError(new ApiError(429, 'RATE_LIMITED', 'x'))).toEqual({
      kind: 'other',
      message: 'Too many tries. Please wait a few seconds and try again.',
    });
  });

  it("puts nginx's 413 (an HTML body, so no error code) on both tiles", async () => {
    const error = await parseErrorResponse(
      new Response('<html><body>413 Request Entity Too Large</body></html>', {
        status: 413,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    expect(mapSubmitError(error)).toEqual({
      kind: 'photos',
      sides: ['front', 'back'],
      message: TOO_BIG_MESSAGE,
    });
  });

  it('marks only the side in details.side, whatever the message says', () => {
    const error = new ApiError(
      400,
      'INVALID_ID_CARD_FILE',
      "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.",
      { side: 'front' },
    );
    expect(mapSubmitError(error)).toEqual({
      kind: 'photos',
      sides: ['front'],
      message:
        "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.",
    });
    // A hostile or unknown side is ignored: back to the words, then both.
    const odd = new ApiError(400, 'INVALID_ID_CARD_FILE', 'The back photo is empty.', {
      side: '<script>',
    });
    expect(mapSubmitError(odd)).toMatchObject({ sides: ['back'] });
  });

  it("finds the side in the API's own messages", () => {
    const sidesOf = (message: string) => {
      const failure = mapSubmitError(new ApiError(400, 'INVALID_ID_CARD_FILE', message));
      return failure.kind === 'photos' ? failure.sides : failure.kind;
    };
    expect(sidesOf('The front photo is too big. Please use a photo under 5 MB.')).toEqual([
      'front',
    ]);
    expect(sidesOf('The back photo could not be read. Please send another photo.')).toEqual([
      'back',
    ]);
    expect(sidesOf('The back photo is missing. Please choose one.')).toEqual(['back']);
    // These name no side: both tiles.
    expect(sidesOf('Please send a JPEG, PNG, WebP or HEIC photo.')).toEqual(['front', 'back']);
    expect(sidesOf('Your photos are too big. Please use photos under 5 MB each.')).toEqual([
      'front',
      'back',
    ]);
  });

  it('uses the generic copy for anything that is not an API error', () => {
    expect(mapSubmitError(new TypeError('boom'))).toEqual({
      kind: 'other',
      message: 'Something went wrong. Please try again.',
    });
    expect(mapSubmitError(undefined)).toMatchObject({ kind: 'other' });
  });

  it("falls back to the code's copy when INVALID_ONBOARDING has no message", () => {
    expect(mapSubmitError(new ApiError(400, 'INVALID_ONBOARDING', ''))).toEqual({
      kind: 'other',
      message: 'Some of your details are missing or not valid.',
    });
  });

  it('keeps a 500 on the page with the shared copy', () => {
    expect(mapSubmitError(new ApiError(500, 'SERVER_ERROR', 'x'))).toEqual({
      kind: 'other',
      message: 'Something went wrong on our side. Please try again.',
    });
  });
});

// 25 Dec 2026: POST /me/onboarding answers 503 with its own sentence when all 8 upload slots of the
// instance are taken or the photo check stays busy past its wait (backend DECODE_BUSY_MESSAGE).
// The page showed the generic "The service is busy right now… Reference: …" instead.
describe('mapSubmitError on 503 SERVICE_UNAVAILABLE', () => {
  const BUSY = "We're checking other students' photos right now. Please try again in a minute.";
  const GENERIC = 'The service is busy right now. Please try again in a moment.';
  const REQUEST_ID = 'abcdef0123456789';
  const busyResponse = (body: string, contentType = 'application/json') =>
    new Response(body, {
      status: 503,
      headers: { 'Content-Type': contentType, 'X-Request-ID': REQUEST_ID },
    });

  it("shows the API's own sentence, without a reference", () => {
    const error = new ApiError(503, 'SERVICE_UNAVAILABLE', BUSY, undefined, {
      requestId: REQUEST_ID,
    });
    expect(mapSubmitError(error)).toEqual({ kind: 'other', message: BUSY });
  });

  it('reads that sentence from the body the API sends', async () => {
    const error = await parseErrorResponse(
      busyResponse(
        JSON.stringify({
          error_code: 'SERVICE_UNAVAILABLE',
          message: BUSY,
          request_id: REQUEST_ID,
        }),
      ),
    );
    expect(mapSubmitError(error)).toEqual({ kind: 'other', message: BUSY });
  });

  it('trims the sentence', () => {
    expect(mapSubmitError(new ApiError(503, 'SERVICE_UNAVAILABLE', `  ${BUSY}\n`))).toEqual({
      kind: 'other',
      message: BUSY,
    });
  });

  it('falls back to the shared busy copy when the message is empty or blank', () => {
    for (const message of ['', '   ', '\n\t']) {
      expect(mapSubmitError(new ApiError(503, 'SERVICE_UNAVAILABLE', message))).toEqual({
        kind: 'other',
        message: GENERIC,
      });
    }
  });

  it('keeps the shared copy and its reference for a 503 the API did not write', async () => {
    // Cloud Run, Firebase Hosting or nginx in front: an HTML, plain or empty body, or an envelope
    // with no message. The client then has only its own fallback sentence, not the API's.
    const bodies: [string, string][] = [
      ['<html><body>503 Service Unavailable</body></html>', 'text/html'],
      ['Service Unavailable', 'text/plain'],
      ['', 'text/plain'],
      [JSON.stringify({ error_code: 'SERVICE_UNAVAILABLE', message: '' }), 'application/json'],
      [JSON.stringify({ error_code: 'SERVICE_UNAVAILABLE' }), 'application/json'],
    ];
    for (const [body, type] of bodies) {
      const error = await parseErrorResponse(busyResponse(body, type));
      expect(error.code).toBe('SERVICE_UNAVAILABLE');
      expect(mapSubmitError(error)).toEqual({
        kind: 'other',
        message: `${GENERIC} Reference: abcdef01`,
      });
    }
  });

  it("leaves other pages' 503 copy as it was", () => {
    const error = new ApiError(503, 'SERVICE_UNAVAILABLE', BUSY, undefined, {
      requestId: REQUEST_ID,
    });
    expect(getErrorMessage(error)).toBe(`${GENERIC} Reference: abcdef01`);
  });
});
