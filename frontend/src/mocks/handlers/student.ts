/**
 * Student account endpoints: onboarding and accepting the terms.
 * Owners: onboarding pages (S02–S04, S11, S13) and profile (S12).
 */
import { http, HttpResponse } from 'msw';
import { isStaffRole, type IdCardSide } from '@/lib/api/types';
import { mockNow } from '../clock';
import { logAudit } from '../db';
import {
  canBook,
  currentMockPrivacyVersion,
  effectiveStatus,
  mustAcceptTerms,
  toIstIso,
  toMe,
} from '../rules';
import { PERSONAL_ACCOUNT_BOOKING_MESSAGE } from './booking';
import { currentMockTerms } from '../terms';
import { api, apiError, checkCsrf, requireStudent, requireUser } from '../utils';

/** api-design.md: JPEG / PNG / WebP, plus HEIC / HEIF as a server-side fallback; max 5 MB each. */
const ID_CARD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ID_CARD_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Starlette's `FormData.get` returns the LAST value of a repeated field; the browser's returns the
 * first. Read every text field and photo through this so a repeated field means the same thing.
 */
function lastValue(form: FormData, key: string): FormDataEntryValue | null {
  return form.getAll(key).at(-1) ?? null;
}

/* The API's messages (backend/app/api/v1/me.py, app/services/onboarding.py, id_card_images.py):
 * the pages show them and pick the tile from "front"/"back" in them. */
const UNREADABLE_FORM_MESSAGE = "We couldn't read that form. Please try again.";
const ALREADY_APPROVED_MESSAGE = 'Your ID is already approved.';
/** Staff did not allow new photos (`allow_reupload` false, H16); a backend test compares it. */
const REUPLOAD_NOT_ALLOWED_MESSAGE =
  "You can't send new photos yourself this time. Please visit the sports office.";
const CONSENT_REQUIRED_MESSAGE = 'Please tick the box to agree to us keeping your photos.';
/** Backend `TERMS_FIRST_MESSAGE` (app/services/onboarding.py): the upload before the rules. */
const TERMS_FIRST_MESSAGE =
  'Please read and accept the terms and conditions before you send your ID card photos.';
/** Backend `PRIVACY_CHANGED_MESSAGE` (app/services/onboarding.py, 22 Dec 2026). */
const PRIVACY_CHANGED_MESSAGE =
  'The privacy notice has changed. Please read it again and tick the box.';
const TERMS_CHANGED_MESSAGE =
  'The terms and conditions have changed. Please read them again and tick the box.';
/** `request.form(max_files=2, max_fields=7)` in me.py: more parts is an unreadable form. */
const MAX_TEXT_FIELDS = 7;
const MAX_FILES = 2;
/** `id_card_images.py`: the type check names the side (23 Dec 2026), like every other refusal. */
const invalidTypeMessage = (side: IdCardSide) =>
  `The ${side} photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.`;
/** Every INVALID_ID_CARD_FILE carries `details.side`, so the page marks only that photo. */
const fileError = (side: IdCardSide, message: string) =>
  apiError(400, 'INVALID_ID_CARD_FILE', message, { side });

/** Blob check that works across realms (browser File, undici File in Node tests). */
function isBlobLike(value: unknown): value is Blob {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Blob).size === 'number' &&
    typeof (value as Blob).type === 'string' &&
    typeof (value as Blob).arrayBuffer === 'function'
  );
}

/** `_read_photo` in me.py: the part must be a file. */
function checkIdCardPresent(value: FormDataEntryValue | null, side: IdCardSide): Blob | Response {
  if (!isBlobLike(value)) {
    return fileError(side, `The ${side} photo is missing. Please choose one.`);
  }
  return value;
}

/** `process_id_card`: empty, over 5 MB, then the type (the mock trusts the declared type). */
function checkIdCardFile(value: Blob, side: IdCardSide): Response | null {
  if (value.size === 0) {
    return fileError(side, `The ${side} photo is empty. Please choose a photo.`);
  }
  if (value.size > ID_CARD_MAX_BYTES) {
    return fileError(side, `The ${side} photo is too big. Please use a photo under 5 MB.`);
  }
  if (!ID_CARD_TYPES.includes(value.type.toLowerCase())) {
    return fileError(side, invalidTypeMessage(side));
  }
  return null;
}

export const studentHandlers = [
  /** [Any signed-in user] `GET /terms` — the current terms and conditions (#150). */
  http.get(api('/terms'), () => {
    const user = requireUser();
    if (user instanceof Response) return user;
    return HttpResponse.json(currentMockTerms(), { headers: { 'Cache-Control': 'no-store' } });
  }),

  /**
   * `POST /me/terms` (ADR-014, 18 Dec 2026): `{ terms_accepted: true, terms_version,
   * privacy_version }` records that the student accepted the current terms and privacy notice
   * (the notice since 22 Dec 2026): the step before the ID photos (first time,
   * after a rejection, at a renewal) or when the rules change, whatever the status; it never
   * changes the status. Staff who book accept here too (ADR-017); a personal-account Super admin
   * gets 403 FORBIDDEN_ROLE. Another version is 400 INVALID_ONBOARDING; any other body 422. A
   * repeat records a fresh acceptance.
   */
  http.post(api('/me/terms'), async ({ request }) => {
    const user = requireUser();
    if (user instanceof Response) return user;
    if (isStaffRole(user.role) && !canBook(user)) {
      return apiError(403, 'FORBIDDEN_ROLE', PERSONAL_ACCOUNT_BOOKING_MESSAGE);
    }
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const body: unknown = await request.json().catch(() => undefined);
    const fields = typeof body === 'object' && body !== null ? Object.keys(body) : null;
    const version = (body as { terms_version?: unknown } | null)?.terms_version;
    const privacy = (body as { privacy_version?: unknown } | null)?.privacy_version;
    const shortText = (value: unknown): value is string =>
      typeof value === 'string' && value.length >= 1 && value.length <= 20;
    if (
      !fields ||
      fields.some(
        (k) => k !== 'terms_accepted' && k !== 'terms_version' && k !== 'privacy_version',
      ) ||
      (body as { terms_accepted?: unknown }).terms_accepted !== true ||
      !shortText(version) ||
      !shortText(privacy)
    ) {
      return apiError(422, 'VALIDATION_ERROR', 'Some details are not valid.');
    }
    if (version !== currentMockTerms().version) {
      return apiError(400, 'INVALID_ONBOARDING', TERMS_CHANGED_MESSAGE);
    }
    if (privacy !== currentMockPrivacyVersion()) {
      return apiError(400, 'INVALID_ONBOARDING', PRIVACY_CHANGED_MESSAGE);
    }
    const before = { terms_version: user.terms_version, privacy_version: user.privacy_version };
    const now = toIstIso(mockNow());
    user.terms_accepted_at = now;
    user.terms_version = currentMockTerms().version;
    user.privacy_accepted_at = now;
    user.privacy_version = privacy;
    // The student's own action (actor = the student), as the API writes it.
    logAudit({
      actor_id: user.id,
      actor_name: user.full_name ?? user.email,
      action_type: 'TERMS_ACCEPTED',
      target_type: 'user',
      target_id: user.id,
      details: {
        before,
        after: { terms_version: currentMockTerms().version, privacy_version: privacy },
      },
      summary: `${user.full_name ?? user.email} accepted the terms and conditions and the privacy notice`,
    });
    return HttpResponse.json(toMe(user));
  }),

  /**
   * [Students only] `POST /me/onboarding` — multipart: consent=true, front_image, back_image (the
   * terms are accepted first, `POST /me/terms`, every time: 403 TERMS_NOT_ACCEPTED until then).
   * Staff get 403 FORBIDDEN_ROLE; APPROVED students 400 INVALID_ONBOARDING. On success the student is PENDING
   * (again), the new photos replace any old ones and the updated `Me` is returned.
   */
  http.post(api('/me/onboarding'), async ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const csrf = checkCsrf(request);
    if (csrf) return csrf;

    // Same order as the API: form, both parts present, caller's status, consent, then the files.
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return apiError(400, 'INVALID_ONBOARDING', UNREADABLE_FORM_MESSAGE);
    }
    const parts = [...form.values()];
    const texts = parts.filter((part) => typeof part === 'string').length;
    if (texts > MAX_TEXT_FIELDS || parts.length - texts > MAX_FILES) {
      return apiError(400, 'INVALID_ONBOARDING', UNREADABLE_FORM_MESSAGE);
    }

    const front = checkIdCardPresent(lastValue(form, 'front_image'), 'front');
    if (front instanceof Response) return front;
    const back = checkIdCardPresent(lastValue(form, 'back_image'), 'back');
    if (back instanceof Response) return back;

    // Like `_assert_can_upload`: an approval past verified_until already reads EXPIRED.
    if (effectiveStatus(user) === 'APPROVED') {
      return apiError(400, 'INVALID_ONBOARDING', ALREADY_APPROVED_MESSAGE);
    }
    if (effectiveStatus(user) === 'REVOKED' && user.allow_reupload === false) {
      return apiError(400, 'INVALID_ONBOARDING', REUPLOAD_NOT_ALLOWED_MESSAGE);
    }

    if (lastValue(form, 'consent') !== 'true') {
      return apiError(400, 'INVALID_ONBOARDING', CONSENT_REQUIRED_MESSAGE);
    }
    // Like `_assert_terms_accepted`: the rules come before the photos, every time (ADR-014).
    if (mustAcceptTerms(user)) {
      return apiError(403, 'TERMS_NOT_ACCEPTED', TERMS_FIRST_MESSAGE);
    }
    const fileError = checkIdCardFile(front, 'front') ?? checkIdCardFile(back, 'back');
    if (fileError) return fileError;

    const now = mockNow().toISOString();
    // A re-upload after a rejection or expiry (or while still waiting) is a resubmission.
    user.is_resubmission = user.onboarding_complete;
    user.onboarding_complete = true;
    user.verification_status = 'PENDING';
    user.id_card_uploaded_at = now;
    user.id_card_consent_at = now;
    user.id_card_photos = { front, back };
    // The last rejection is kept for the approver ("Last time: …", G16); /me shows it only
    // while REVOKED, so the student no longer sees it. An approval clears it.

    return HttpResponse.json(toMe(user));
  }),
];
