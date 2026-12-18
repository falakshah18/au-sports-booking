/**
 * The ID photos the student has picked so far, in memory only (large files; never written to
 * storage), for one user id. Cleared after a successful submit, on sign-out and when the session
 * ends.
 */
import type { IdCardSide } from '@/lib/api/types';

/** The files that will be uploaded, per side. Thumbnails are made (and revoked) by the tile. */
export type PhotoSet = Partial<Record<IdCardSide, File>>;

/** Key of the removed programme step's draft: cleared too, so no stale copy lingers. */
const LEGACY_DETAILS_KEY = 'onboarding-draft';

/** Kept per user id, so on a shared device one student's ID photos never show for the next. */
let photoDraft: { userId: string; photos: PhotoSet } | null = null;

export function loadPhotoDraft(userId: string): PhotoSet {
  return photoDraft?.userId === userId ? { ...photoDraft.photos } : {};
}

export function savePhotoDraft(userId: string, photos: PhotoSet): void {
  photoDraft = { userId, photos: { ...photos } };
}

/** After a successful submit, a sign-out or the end of the session: forget everything. */
export function clearOnboardingDraft(): void {
  try {
    sessionStorage.removeItem(LEGACY_DETAILS_KEY);
  } catch {
    // Storage unavailable: nothing was saved there either.
  }
  photoDraft = null;
}
