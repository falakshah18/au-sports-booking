import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { CONNECTION_MESSAGE, mapSubmitError } from './submitErrors';

describe('mapSubmitError', () => {
  it('puts file errors on the tiles, on the side the server names', () => {
    expect(
      mapSubmitError(new ApiError(400, 'INVALID_ID_CARD_FILE', 'The back photo is not an image.')),
    ).toEqual({
      kind: 'photos',
      sides: ['back'],
      message: 'Please upload a JPEG, PNG or WebP photo under 5 MB.',
    });
    expect(mapSubmitError(new ApiError(400, 'INVALID_ID_CARD_FILE', 'bad'))).toMatchObject({
      kind: 'photos',
      sides: ['front', 'back'],
    });
    expect(mapSubmitError(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'x'))).toMatchObject({
      kind: 'photos',
      sides: ['front', 'back'],
    });
  });

  it('sends INVALID_ONBOARDING back to step 1 with the server message', () => {
    expect(
      mapSubmitError(new ApiError(400, 'INVALID_ONBOARDING', 'Choose the year you joined AU.')),
    ).toEqual({ kind: 'details', message: 'Choose the year you joined AU.' });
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
});
