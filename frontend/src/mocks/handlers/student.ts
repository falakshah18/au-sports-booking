/**
 * Student account endpoints: programmes + onboarding.
 * Owners: onboarding pages (S02–S04, S11, S13) and profile (S12).
 */
import { http, HttpResponse } from 'msw';
import type { IdCardSide } from '@/lib/api/types';
import { mockNow, mockToday } from '../clock';
import { db } from '../db';
import { toMe } from '../rules';
import { api, apiError, checkCsrf, requireStudent } from '../utils';

/** api-design.md: JPEG / PNG / WebP, plus HEIC / HEIF as a server-side fallback; max 5 MB each. */
const ID_CARD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ID_CARD_MAX_BYTES = 5 * 1024 * 1024;

/**
 * TODO(contract): api-design.md rejects an "implausible admission year" without giving a range.
 * Assumed here: the current IST year or up to 10 years before it.
 */
const ADMISSION_YEAR_LOOKBACK = 10;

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

function checkIdCardFile(value: FormDataEntryValue | null, side: IdCardSide): Blob | Response {
  if (!isBlobLike(value) || value.size === 0) {
    return apiError(400, 'INVALID_ID_CARD_FILE', `The ${side} photo of the ID card is missing.`);
  }
  if (!ID_CARD_TYPES.includes(value.type.toLowerCase())) {
    return apiError(
      400,
      'INVALID_ID_CARD_FILE',
      `The ${side} photo must be a JPEG, PNG, WebP or HEIC image.`,
    );
  }
  if (value.size > ID_CARD_MAX_BYTES) {
    return apiError(400, 'INVALID_ID_CARD_FILE', `The ${side} photo is larger than 5 MB.`);
  }
  return value;
}

export const studentHandlers = [
  /** Active programmes for the onboarding dropdown. */
  http.get(api('/programs'), () => HttpResponse.json(db.programs.filter((p) => p.is_active))),

  /**
   * [Students only] `POST /me/onboarding` — multipart: program_id, admission_year, consent=true,
   * front_image, back_image. Staff get 403 FORBIDDEN_ROLE; APPROVED students 400
   * INVALID_ONBOARDING. On success the student is PENDING (again), the new photos replace any old
   * ones and the updated `Me` is returned.
   */
  http.post(api('/me/onboarding'), async ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const csrf = checkCsrf(request);
    if (csrf) return csrf;

    if (user.onboarding_complete && user.verification_status === 'APPROVED') {
      return apiError(400, 'INVALID_ONBOARDING', 'Your ID is already approved.');
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return apiError(400, 'INVALID_ONBOARDING', 'Send the details as multipart/form-data.');
    }

    const programId = Number(form.get('program_id'));
    const program = db.programs.find((p) => p.id === programId && p.is_active);
    if (!program) return apiError(400, 'INVALID_ONBOARDING', 'Choose an active programme.');

    const year = Number(form.get('admission_year'));
    const thisYear = Number(mockToday().slice(0, 4));
    if (!Number.isInteger(year) || year > thisYear || year < thisYear - ADMISSION_YEAR_LOOKBACK) {
      return apiError(400, 'INVALID_ONBOARDING', 'That admission year does not look right.');
    }

    if (form.get('consent') !== 'true') {
      return apiError(400, 'INVALID_ONBOARDING', 'Consent to keep the ID card photos is required.');
    }

    const front = checkIdCardFile(form.get('front_image'), 'front');
    if (front instanceof Response) return front;
    const back = checkIdCardFile(form.get('back_image'), 'back');
    if (back instanceof Response) return back;

    const now = mockNow().toISOString();
    // A re-upload after a rejection or expiry (or while still waiting) is a resubmission.
    user.is_resubmission = user.onboarding_complete;
    user.program_id = program.id;
    user.admission_year = year;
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
];
