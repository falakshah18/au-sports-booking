import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { IdCardSide } from '@/lib/api/types';
import { TOO_BIG_MESSAGE } from './imagePipeline';

export const CONNECTION_MESSAGE =
  "Your photos didn't finish sending. Check your connection and try again.";

/** What the photos page does with a failed `POST /me/onboarding`. */
export type SubmitFailure =
  /** Error on the tile(s); the photos stay so the student only retakes the bad one. */
  | { kind: 'photos'; sides: IdCardSide[]; message: string }
  /** Back to step 1 with the server's message. */
  | { kind: 'details'; message: string }
  /** The terms box (#150): not ticked when it had to be, or the terms changed meanwhile. */
  | { kind: 'terms'; message: string }
  /** Timeout or no network: nothing wrong with the photos, try again. */
  | { kind: 'connection'; message: string }
  | { kind: 'other'; message: string };

/** "Please tick the box to accept the terms and conditions." / "The terms and conditions have changed. …" */
const TERMS_MESSAGE = /\bterms and conditions\b/i;

/** Which side(s) a server message is about ("The back photo …"); both when it doesn't say. */
function sidesFrom(message: string): IdCardSide[] {
  const front = /\bfront\b/i.test(message);
  const back = /\bback\b/i.test(message);
  if (front && !back) return ['front'];
  if (back && !front) return ['back'];
  return ['front', 'back'];
}

export function mapSubmitError(error: unknown): SubmitFailure {
  if (isApiError(error, 'INVALID_ID_CARD_FILE')) {
    return { kind: 'photos', sides: sidesFrom(error.message), message: getErrorMessage(error) };
  }
  // nginx answers 413 with an HTML page, so there may be no error code (#84 maps it to
  // PAYLOAD_TOO_LARGE); the status alone is enough.
  if (isApiError(error, 'PAYLOAD_TOO_LARGE') || (isApiError(error) && error.status === 413)) {
    return { kind: 'photos', sides: ['front', 'back'], message: TOO_BIG_MESSAGE };
  }
  if (isApiError(error, 'INVALID_ONBOARDING')) {
    const message = error.message || getErrorMessage(error);
    // The API's two terms messages (services/onboarding.py) are about this step, not step 1.
    if (TERMS_MESSAGE.test(message)) return { kind: 'terms', message };
    return { kind: 'details', message };
  }
  if (isApiError(error, 'TIMEOUT') || isApiError(error, 'NETWORK_ERROR')) {
    return { kind: 'connection', message: CONNECTION_MESSAGE };
  }
  // RATE_LIMITED and the rest: the shared error-code copy.
  return { kind: 'other', message: getErrorMessage(error) };
}
