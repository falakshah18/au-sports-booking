import { ApiError } from './client';
import type { KnownApiErrorCode } from './types';

/**
 * Plain-English messages per error code — the "UI Copy for Errors" table in
 * docs/04-engineering/error-handling.md. The UI never shows the raw error_code.
 * Context-specific copy (e.g. SLOT_FULL on undo no-show, NO_SHOW_TOO_EARLY with the real time)
 * is written by the page that handles it.
 */
const MESSAGES: Partial<Record<KnownApiErrorCode, string>> = {
  UNAUTHENTICATED: 'Your session has ended. Please sign in again.',
  DOMAIN_RESTRICTED: 'Please use an @ahduni.edu.in Google account.',
  ACCOUNT_UNVERIFIED: 'Your ID needs to be approved before you can book.',
  CSRF_FAILED: 'Your session needs a refresh. Reload the page and try again.',
  FEATURE_DISABLED: 'This option is turned off by the sports office right now.',
  FORBIDDEN: "You don't have access to this page.",
  FORBIDDEN_ROLE: "You don't have access to this. Ask a Super admin if something needs fixing.",
  NOT_FOUND: "We couldn't find that. It may have been cancelled or removed.",
  INVALID_WINDOW: 'That time can no longer be booked.',
  // Also returned when staff cancelled or marked a no-show at the same moment (that change won).
  CANCELLATION_WINDOW_CLOSED:
    "You can't cancel this booking yourself any more. It may have started, or the sports office has already changed it.",
  // Also returned when a student's cancel or another staff member's change won the race.
  INVALID_OVERRIDE:
    'This booking has already changed — the student or another staff member may have just acted. Refresh to see the latest.',
  NO_SHOW_TOO_EARLY: "It's too early to mark a no-show for this game.",
  INVALID_SETTINGS: 'Some of these values are not valid. Check them and try again.',
  INVALID_ONBOARDING: 'Some of your details are missing or not valid.',
  VERIFICATION_EXPIRY_REQUIRED: 'Pick the date until which this student can book.',
  INVALID_BLOCK_RANGE: 'That repeat range is too long or matches no days.',
  INVALID_ID_CARD_FILE: 'Please upload a JPEG, PNG or WebP photo under 5 MB.',
  QUOTA_EXCEEDED: "You've used all your bookings for today.",
  ALREADY_BOOKED_THIS_SLOT: 'You already have a spot at this time.',
  SLOT_FULL: 'Sorry, that spot just went.',
  SLOT_UNAVAILABLE: 'This time is closed now.',
  SPORT_INACTIVE: 'This sport is closed. Open the sport first, then add or reopen its courts.',
  ALREADY_STAFF: 'This person is already on the staff list.',
  LAST_SUPER_ADMIN: "You can't remove the last Super admin. Make someone else a Super admin first.",
  INVALID_STATUS_TRANSITION: "This student's status has just changed. Refreshing the list.",
  ID_PHOTOS_CHANGED: 'This student has sent new photos since you opened them. Please look again.',
  DUPLICATE_RESOURCE: 'That name is already used. Pick a different name.',
  RATE_LIMITED: 'Too many tries. Please wait a few seconds and try again.',
  VALIDATION_ERROR: 'Some details are not valid. Check them and try again.',
  SERVER_ERROR: 'Something went wrong on our side. Please try again.',
  NETWORK_ERROR: "We couldn't reach the server. Check your connection and try again.",
  UNKNOWN_ERROR: 'Something went wrong. Please try again.',
};

/** Best user-facing message for any thrown value: the docs' copy for known codes, else the server's. */
export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return MESSAGES[error.code as KnownApiErrorCode] ?? (error.message || MESSAGES.UNKNOWN_ERROR!);
  }
  return MESSAGES.UNKNOWN_ERROR!;
}

/** The fixed plain-English message for a code (ignores the server's message). */
export function messageForCode(code: KnownApiErrorCode): string {
  return MESSAGES[code] ?? MESSAGES.UNKNOWN_ERROR!;
}
