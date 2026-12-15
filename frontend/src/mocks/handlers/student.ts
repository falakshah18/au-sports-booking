/**
 * Student account endpoints: programmes + onboarding.
 * Owners: onboarding pages (S02–S04, S11, S13) and profile (S12).
 */
import { http, HttpResponse } from 'msw';
import type { IdCardSide } from '@/lib/api/types';
import { mockNow, mockToday } from '../clock';
import { db, logAudit } from '../db';
import { effectiveStatus, termsDue, toIstIso, toMe } from '../rules';
import { currentMockTerms } from '../terms';
import { api, apiError, checkCsrf, requireStudent, requireUser } from '../utils';

/** api-design.md: JPEG / PNG / WebP, plus HEIC / HEIF as a server-side fallback; max 5 MB each. */
const ID_CARD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ID_CARD_MAX_BYTES = 5 * 1024 * 1024;

/** Same as the API (`admission_year_range()`): the current IST year or up to 10 years before it. */
export const ADMISSION_YEAR_LOOKBACK = 10;
/** Same as the API (`graduation_year_range()`): the admission year to this IST year + 10. */
export const GRADUATION_YEAR_LOOKAHEAD = 10;

/**
 * Starlette's `FormData.get` returns the LAST value of a repeated field; the browser's returns the
 * first. Read every text field and photo through this so a repeated field means the same thing.
 */
function lastValue(form: FormData, key: string): FormDataEntryValue | null {
  return form.getAll(key).at(-1) ?? null;
}

/**
 * `_int_field` in me.py: plain ASCII digits (1-9 of them) after trimming, else null — so
 * "2030.0", "0x7ee", "+2030" or "" are refused exactly as the API refuses them.
 */
function intField(value: FormDataEntryValue | null): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^[0-9]{1,9}$/.test(text) ? Number(text) : null;
}

/* The API's messages (backend/app/api/v1/me.py, app/services/onboarding.py, id_card_images.py):
 * the pages show them and pick the tile from "front"/"back" in them. */
const UNREADABLE_FORM_MESSAGE = "We couldn't read that form. Please try again.";
const ALREADY_APPROVED_MESSAGE = 'Your ID is already approved.';
/** Staff did not allow new photos (`allow_reupload` false, H16); a backend test compares it. */
const REUPLOAD_NOT_ALLOWED_MESSAGE =
  "You can't send new photos yourself this time. Please visit the sports office.";
const INVALID_PROGRAM_MESSAGE = 'Choose your programme from the list.';
const INVALID_ADMISSION_YEAR_MESSAGE = 'Choose the year you joined AU.';
const CONSENT_REQUIRED_MESSAGE = 'Please tick the box to agree to us keeping your photos.';
const TERMS_REQUIRED_MESSAGE = 'Please tick the box to accept the terms and conditions.';
const TERMS_CHANGED_MESSAGE =
  'The terms and conditions have changed. Please read them again and tick the box.';
/** `request.form(max_files=2, max_fields=7)` in me.py: more parts is an unreadable form. */
const MAX_TEXT_FIELDS = 7;
const MAX_FILES = 2;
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
  /** Active programmes for the onboarding dropdown. */
  http.get(api('/programs'), () => HttpResponse.json(db.programs.filter((p) => p.is_active))),

  /** [Any signed-in user] `GET /terms` — the current terms and conditions (#150). */
  http.get(api('/terms'), () => {
    const user = requireUser();
    if (user instanceof Response) return user;
    return HttpResponse.json(currentMockTerms(), { headers: { 'Cache-Control': 'no-store' } });
  }),

  /**
   * [Students only] `POST /me/terms` — the rules gate (#150, R6): `{ terms_accepted: true,
   * terms_version }` records an acceptance of the current version without photos (e.g. after a
   * renewal at the desk cleared it). Another version is 400 INVALID_ONBOARDING; any other body 422.
   */
  http.post(api('/me/terms'), async ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const body: unknown = await request.json().catch(() => undefined);
    const fields = typeof body === 'object' && body !== null ? Object.keys(body) : null;
    const version = (body as { terms_version?: unknown } | null)?.terms_version;
    if (
      !fields ||
      fields.some((k) => k !== 'terms_accepted' && k !== 'terms_version') ||
      (body as { terms_accepted?: unknown }).terms_accepted !== true ||
      typeof version !== 'string' ||
      version.length < 1 ||
      version.length > 20
    ) {
      return apiError(422, 'VALIDATION_ERROR', 'Some details are not valid.');
    }
    if (version !== currentMockTerms().version) {
      return apiError(400, 'INVALID_ONBOARDING', TERMS_CHANGED_MESSAGE);
    }
    user.terms_accepted_at = toIstIso(mockNow());
    user.terms_version = currentMockTerms().version;
    return HttpResponse.json(toMe(user));
  }),

  /**
   * [Students only] `POST /me/onboarding` — multipart: program_id, admission_year, graduation_year,
   * consent=true, terms_accepted=true + terms_version (when `me.terms.must_accept`), front_image,
   * back_image. Staff get 403 FORBIDDEN_ROLE; APPROVED students 400 INVALID_ONBOARDING. On success
   * the student is PENDING (again), the new photos replace any old ones and the updated `Me` is
   * returned.
   */
  http.post(api('/me/onboarding'), async ({ request }) => {
    const user = requireStudent();
    if (user instanceof Response) return user;
    const csrf = checkCsrf(request);
    if (csrf) return csrf;

    // Same order as the API: form, both parts present, caller's status, details, then the files.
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

    const programId = intField(lastValue(form, 'program_id'));
    const program = db.programs.find((p) => p.id === programId && p.is_active);
    if (!program) return apiError(400, 'INVALID_ONBOARDING', INVALID_PROGRAM_MESSAGE);

    const year = intField(lastValue(form, 'admission_year'));
    const thisYear = Number(mockToday().slice(0, 4));
    if (year === null || year > thisYear || year < thisYear - ADMISSION_YEAR_LOOKBACK) {
      return apiError(400, 'INVALID_ONBOARDING', INVALID_ADMISSION_YEAR_MESSAGE);
    }

    // Required since 13 Dec 2026; informational only (never touches verified_until).
    const graduation = intField(lastValue(form, 'graduation_year'));
    if (
      graduation === null ||
      graduation < year ||
      graduation > thisYear + GRADUATION_YEAR_LOOKAHEAD
    ) {
      return apiError(
        400,
        'INVALID_ONBOARDING',
        `Pick your graduation year: from your enrolment year to ${thisYear + GRADUATION_YEAR_LOOKAHEAD}.`,
      );
    }

    if (lastValue(form, 'consent') !== 'true') {
      return apiError(400, 'INVALID_ONBOARDING', CONSENT_REQUIRED_MESSAGE);
    }
    // `terms_to_record` (services/onboarding.py): a tick must name the current version; no tick is
    // fine only when the student already accepted it for this approval period.
    const ticked = lastValue(form, 'terms_accepted') === 'true';
    if (ticked && lastValue(form, 'terms_version') !== currentMockTerms().version) {
      return apiError(400, 'INVALID_ONBOARDING', TERMS_CHANGED_MESSAGE);
    }
    if (!ticked && termsDue(user)) {
      return apiError(400, 'INVALID_ONBOARDING', TERMS_REQUIRED_MESSAGE);
    }

    const fileError = checkIdCardFile(front, 'front') ?? checkIdCardFile(back, 'back');
    if (fileError) return fileError;

    const now = mockNow().toISOString();
    // A re-upload after a rejection or expiry (or while still waiting) is a resubmission.
    user.is_resubmission = user.onboarding_complete;
    user.program_id = program.id;
    user.admission_year = year;
    user.graduation_year = graduation;
    user.onboarding_complete = true;
    user.verification_status = 'PENDING';
    user.id_card_uploaded_at = now;
    user.id_card_consent_at = now;
    user.id_card_photos = { front, back };
    // The last rejection is kept for the approver ("Last time: …", G16); /me shows it only
    // while REVOKED, so the student no longer sees it. An approval clears it.
    if (ticked) {
      const before = user.terms_version;
      user.terms_accepted_at = toIstIso(now);
      user.terms_version = currentMockTerms().version;
      // The student's own action (actor = the student), as the API writes it.
      logAudit({
        actor_id: user.id,
        actor_name: user.full_name ?? user.email,
        action_type: 'TERMS_ACCEPTED',
        target_type: 'user',
        target_id: user.id,
        details: {
          before: { terms_version: before },
          after: { terms_version: currentMockTerms().version },
        },
        summary: `${user.full_name ?? user.email} accepted the terms and conditions`,
      });
    }

    return HttpResponse.json(toMe(user));
  }),
];
