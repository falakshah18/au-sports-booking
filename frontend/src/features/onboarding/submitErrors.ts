import { isApiError } from '@/lib/api/client';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import type { IdCardSide } from '@/lib/api/types';
import { TOO_BIG_MESSAGE } from './imagePipeline';

export const CONNECTION_MESSAGE =
  "Your photos didn't finish sending. Check your connection and try again.";

/** What the photos page does with a failed `POST /me/onboarding`. */
export type SubmitFailure =
  /** Error on the tile(s); the photos stay so the student only retakes the bad one. */
  | { kind: 'photos'; sides: IdCardSide[]; message: string }
  /** Timeout or no network: nothing wrong with the photos, try again. */
  | { kind: 'connection'; message: string }
  | { kind: 'other'; message: string };

/**
 * Which side(s) a refusal is about: `details.side` (the API sends it since 23 Dec 2026), else the
 * side its message names ("The back photo …"), else both.
 */
function sidesFrom(details: unknown, message: string): IdCardSide[] {
  const side =
    details && typeof details === 'object' ? (details as { side?: unknown }).side : undefined;
  if (side === 'front' || side === 'back') return [side];
  const front = /\bfront\b/i.test(message);
  const back = /\bback\b/i.test(message);
  if (front && !back) return ['front'];
  if (back && !front) return ['back'];
  return ['front', 'back'];
}

export function mapSubmitError(error: unknown): SubmitFailure {
  if (isApiError(error, 'INVALID_ID_CARD_FILE')) {
    // The API's sentence names the side and says what to do ("The back photo is too small to
    // read…"); the shared copy is only a fallback for an empty message.
    const message = error.message.trim() || getErrorMessage(error);
    return { kind: 'photos', sides: sidesFrom(error.details, error.message), message };
  }
  // nginx answers 413 with an HTML page, so there may be no error code (#84 maps it to
  // PAYLOAD_TOO_LARGE); the status alone is enough.
  if (isApiError(error, 'PAYLOAD_TOO_LARGE') || (isApiError(error) && error.status === 413)) {
    return { kind: 'photos', sides: ['front', 'back'], message: TOO_BIG_MESSAGE };
  }
  if (isApiError(error, 'INVALID_ONBOARDING')) {
    return { kind: 'other', message: error.message || getErrorMessage(error) };
  }
  // The API's own 503 (25 Dec 2026): every upload slot of the instance is taken, or the photo
  // check stayed busy past its wait. Its sentence says what to do, so no reference is added. A 503
  // the API did not write (Cloud Run or a proxy: no envelope, so the client put in its fallback
  // sentence) or a blank one keeps the shared copy and its reference, as on every other page.
  if (isApiError(error, 'SERVICE_UNAVAILABLE')) {
    const message = error.message.trim();
    const fromApi = message !== '' && message !== messageForCode('UNKNOWN_ERROR');
    return { kind: 'other', message: fromApi ? message : getErrorMessage(error) };
  }
  if (isApiError(error, 'TIMEOUT') || isApiError(error, 'NETWORK_ERROR')) {
    return { kind: 'connection', message: CONNECTION_MESSAGE };
  }
  // RATE_LIMITED and the rest: the shared error-code copy.
  return { kind: 'other', message: getErrorMessage(error) };
}
