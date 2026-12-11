/**
 * What the student has entered so far, kept between the two onboarding routes:
 * - step 1 (programme + admission year) in sessionStorage, so a reload keeps it;
 * - step 2 photos in memory only (large blobs; never written to storage).
 * Everything is keyed by user id so a shared device never shows someone else's draft.
 */
import type { IdCardSide, Me } from '@/lib/api/types';

export interface OnboardingDetails {
  program_id: number;
  admission_year: number;
}

export interface PreparedPhoto {
  /** The compressed image that will be uploaded. */
  blob: Blob;
  /** `blob:` URL for the thumbnail (revoked when replaced or cleared). */
  previewUrl: string | null;
}

export type PhotoSet = Partial<Record<IdCardSide, PreparedPhoto>>;

const DETAILS_KEY = 'au-onboarding-details';

function session(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function loadDetailsDraft(userId: string): OnboardingDetails | null {
  try {
    const raw = session()?.getItem(DETAILS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OnboardingDetails> & { user_id?: string };
    if (parsed.user_id !== userId) return null;
    if (!Number.isInteger(parsed.program_id) || !Number.isInteger(parsed.admission_year)) {
      return null;
    }
    return { program_id: parsed.program_id!, admission_year: parsed.admission_year! };
  } catch {
    return null;
  }
}

export function saveDetailsDraft(userId: string, details: OnboardingDetails): void {
  try {
    session()?.setItem(DETAILS_KEY, JSON.stringify({ user_id: userId, ...details }));
  } catch {
    // Private mode / storage full: the photos step falls back to the details in `me`.
  }
}

/**
 * Step-1 values for this student: the draft if there is one, else what the server already knows
 * (rejected, expired or waiting students re-checking their ID), else nothing.
 */
export function currentDetails(me: Me): Partial<OnboardingDetails> {
  const draft = loadDetailsDraft(me.id);
  if (draft) return draft;
  return {
    program_id: me.program?.id ?? undefined,
    admission_year: me.admission_year ?? undefined,
  };
}

/** Both step-1 values, or null if step 1 still needs doing. */
export function completeDetails(me: Me): OnboardingDetails | null {
  const { program_id, admission_year } = currentDetails(me);
  return program_id !== undefined && admission_year !== undefined
    ? { program_id, admission_year }
    : null;
}

/** How many admission years the dropdown offers (5-year programmes plus gap/repeat years). */
const YEARS_SHOWN = 9;

/**
 * Admission-year options, newest first; keeps an older saved year selectable.
 * TODO(contract): api-design.md only says "implausible admission year" is refused (no range).
 */
export function admissionYears(currentYear: number, saved?: number): number[] {
  const years = Array.from({ length: YEARS_SHOWN }, (_, i) => currentYear - i);
  if (saved !== undefined && !years.includes(saved) && saved <= currentYear) years.push(saved);
  return years;
}

let photoDraft: { userId: string; photos: PhotoSet } | null = null;

export function loadPhotoDraft(userId: string): PhotoSet {
  return photoDraft?.userId === userId ? { ...photoDraft.photos } : {};
}

export function savePhotoDraft(userId: string, photos: PhotoSet): void {
  photoDraft = { userId, photos: { ...photos } };
}

export function revokePreview(photo: PreparedPhoto | undefined): void {
  if (photo?.previewUrl && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(photo.previewUrl);
  }
}

/** After a successful submit (or sign-out): forget everything. */
export function clearOnboardingDraft(): void {
  session()?.removeItem(DETAILS_KEY);
  if (photoDraft) {
    revokePreview(photoDraft.photos.front);
    revokePreview(photoDraft.photos.back);
  }
  photoDraft = null;
}
