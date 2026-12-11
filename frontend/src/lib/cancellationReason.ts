/**
 * `bookings.cancellation_reason` for office cancellations (`CANCELLED_BY_ADMIN`, database.md):
 * the staff reason, the block's reason, a human-readable cause for revocation / ID-photo deletion /
 * closing a sport or court, or the code `VERIFICATION_EXPIRED` (expiry sweep or a shortened
 * `verified_until`). Codes are turned into plain words here; free text is shown as written.
 */

/** Stored by the expiry sweep and when staff shorten a student's `verified_until`. */
export const VERIFICATION_EXPIRED = 'VERIFICATION_EXPIRED';

export interface OfficeReasonText {
  text: string;
  /** Free text written by staff (or the server) — shown in quotes, signed "Sports office". */
  quoted: boolean;
}

/** What a student reads on an office-cancelled booking. */
export function officeReasonForStudent(reason: string | null | undefined): OfficeReasonText {
  const value = reason?.trim();
  if (!value) return { text: 'The sports office cancelled this booking.', quoted: false };
  if (value === VERIFICATION_EXPIRED) {
    return {
      text: 'Your ID check runs out before this date, so this booking was cancelled.',
      quoted: false,
    };
  }
  return { text: value, quoted: true };
}

/** Short words for staff lists (History): codes become words, free text is kept. */
export function officeReasonForStaff(reason: string | null | undefined): string | null {
  const value = reason?.trim();
  if (!value) return null;
  return value === VERIFICATION_EXPIRED ? 'ID check expired' : value;
}
