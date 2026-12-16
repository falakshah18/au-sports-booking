/**
 * Student account endpoints: onboarding and accepting the terms.
 * Owners: onboarding pages (S02–S04, S11, S13) and profile (S12).
 */
import { http, HttpResponse } from 'msw';
import type { IdCardSide } from '@/lib/api/types';
import { mockNow } from '../clock';
import { effectiveStatus, toMe } from '../rules';
import { api, apiError, checkCsrf, requireStudent } from '../utils';

/** api-design.md: JPEG / PNG / WebP, plus HEIC / HEIF as a server-side fallback; max 5 MB each. */
const ID_CARD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ID_CARD_MAX_BYTES = 5 * 1024 * 1024;

/* The API's messages (backend/app/api/v1/me.py, app/services/onboarding.py, id_card_images.py):
 * the pages show them and pick the tile from "front"/"back" in them. */
const UNREADABLE_FORM_MESSAGE = "We couldn't read that form. Please try again.";
const ALREADY_APPROVED_MESSAGE = 'Your ID is already approved.';
const CONSENT_REQUIRED_MESSAGE = 'Please tick the box to agree to us keeping your photos.';
/** Names no side: the server finds the type from the bytes, before it knows anything else. */
const INVALID_TYPE_MESSAGE = 'Please send a JPEG, PNG, WebP or HEIC photo.';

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
    return apiError(
      400,
      'INVALID_ID_CARD_FILE',
      `The ${side} photo is missing. Please choose one.`,
    );
  }
  return value;
}

/** `process_id_card`: empty, over 5 MB, then the type (the mock trusts the declared type). */
function checkIdCardFile(value: Blob, side: IdCardSide): Response | null {
  if (value.size === 0) {
    return apiError(
      400,
      'INVALID_ID_CARD_FILE',
      `The ${side} photo is empty. Please choose a photo.`,
    );
  }
  if (value.size > ID_CARD_MAX_BYTES) {
    return apiError(
      400,
      'INVALID_ID_CARD_FILE',
      `The ${side} photo is too big. Please use a photo under 5 MB.`,
    );
  }
  if (!ID_CARD_TYPES.includes(value.type.toLowerCase())) {
    return apiError(400, 'INVALID_ID_CARD_FILE', INVALID_TYPE_MESSAGE);
  }
  return null;
}

export const studentHandlers = [
  /**
   * [Students only] `POST /me/onboarding` — multipart: consent=true, front_image, back_image. Staff get 403 FORBIDDEN_ROLE; APPROVED students 400
   * INVALID_ONBOARDING. On success the student is PENDING (again), the new photos replace any old
   * ones and the updated `Me` is returned.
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

    const front = checkIdCardPresent(form.get('front_image'), 'front');
    if (front instanceof Response) return front;
    const back = checkIdCardPresent(form.get('back_image'), 'back');
    if (back instanceof Response) return back;

    // Like `_assert_can_upload`: an approval past verified_until already reads EXPIRED.
    if (effectiveStatus(user) === 'APPROVED') {
      return apiError(400, 'INVALID_ONBOARDING', ALREADY_APPROVED_MESSAGE);
    }

    if (form.get('consent') !== 'true') {
      return apiError(400, 'INVALID_ONBOARDING', CONSENT_REQUIRED_MESSAGE);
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
    user.rejection_reason = null;
    user.rejected_at = null;
    user.rejected_by_name = null;

    return HttpResponse.json(toMe(user));
  }),

  /**
   * [Students only] `POST /me/terms/accept` — records that the student accepted the current terms
   * and conditions, like the API: only an effectively APPROVED student (else 409
   * INVALID_STATUS_TRANSITION); accepting again keeps the first time. Returns the updated `Me`.
   */
  http.post(api('/me/terms/accept'), ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    if (effectiveStatus(user) !== 'APPROVED') {
      return apiError(
        409,
        'INVALID_STATUS_TRANSITION',
        'You can accept the terms once your ID is approved.',
      );
    }
    user.terms_accepted_at ??= mockNow().toISOString();
    return HttpResponse.json(toMe(user));
  }),
];
