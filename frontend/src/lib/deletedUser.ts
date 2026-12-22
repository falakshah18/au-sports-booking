/**
 * Anonymised users (ADR-011, decision G29): when a student's personal data is deleted, their row
 * keeps its bookings and audit rows but the name is removed and the email becomes a tombstone:
 * `deleted-<id as 32 hex digits>@deleted.invalid` from the API (`models.user.tombstone_email`),
 * `deleted-<uuid>@invalid` in older mock data. Staff screens show "Deleted user" / "Deleted
 * student" instead of it. (Until 22 Dec 2026 only `@invalid` was recognised.)
 */
const TOMBSTONE = /^deleted-[^\s@]+@(?:deleted\.)?invalid$/i;
const TOMBSTONE_IN_TEXT = /\bdeleted-[^\s@]+@(?:deleted\.)?invalid\b/gi;

export function isDeletedUserEmail(email: string | null | undefined): boolean {
  return Boolean(email && TOMBSTONE.test(email.trim()));
}

/** "deleted-…@invalid accepted the terms" → "A deleted user accepted the terms". */
export function withoutDeletedUserEmails(text: string): string {
  return text.replace(TOMBSTONE_IN_TEXT, (_match, offset: number) =>
    offset === 0 ? 'A deleted user' : 'a deleted user',
  );
}
