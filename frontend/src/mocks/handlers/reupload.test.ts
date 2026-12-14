import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  getMe,
  submitOnboarding,
  updateUserStatus,
  updateUserVerification,
} from '@/lib/api/endpoints';
import type { OnboardingInput } from '@/lib/api/types';
import { addDays } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { addMonths, findUser, OFFICE_CANCEL_REASON } from '../rules';
import { MOCK_TERMS } from '../terms';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The mock answers #42 and H16 exactly as the API does (backend tests: test_reupload_allowed.py,
 * test_admin_verification*.py): allow_reupload on reject / stop access, the refused re-upload,
 * the compulsory stop-access reason, and PATCH /admin/users/{id}/verification's checks.
 */
const nodeBuffer = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:buffer'): { Blob: typeof Blob; File: typeof File } };
  }
).process.getBuiltinModule('node:buffer');

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(async () => {
  resetDb();
  ensureMockCsrfCookie();
  const nodeForm = await new Response(new URLSearchParams('a=1')).formData();
  vi.stubGlobal('FormData', nodeForm.constructor);
  vi.stubGlobal('File', nodeBuffer.File);
});

const as = (persona: PersonaId) => setPersonaId(persona);
const thisYear = () => Number(mockToday().slice(0, 4));

function photos(): Pick<OnboardingInput, 'front_image' | 'back_image'> {
  const photo = () => new nodeBuffer.Blob([new Uint8Array(2048)], { type: 'image/jpeg' });
  return { front_image: photo(), back_image: photo() };
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error))
      return { status: error.status, code: error.code, message: error.message };
    throw error;
  }
  throw new Error('expected the request to fail');
}

describe('allow_reupload (H16)', () => {
  it('defaults to true for a rejection and false for stopping access', async () => {
    as('reception_admin');
    const rejected = await updateUserStatus('u-riya', {
      status: 'REVOKED',
      reason_code: 'PHOTO_UNCLEAR',
      reason: 'Your photo is blurry or too dark. Please retake it in good light.',
    });
    const stopped = await updateUserStatus('u-student-approved', {
      status: 'REVOKED',
      reason: 'You have left AU.',
    });
    expect(rejected.rejection?.allow_reupload).toBe(true);
    expect(stopped.rejection?.allow_reupload).toBe(false);
  });

  it('takes the staff choice either way and refuses a non-boolean (422)', async () => {
    as('reception_admin');
    const kept = await updateUserStatus('u-riya', {
      status: 'REVOKED',
      reason_code: 'PHOTO_UNCLEAR',
      reason: 'Please bring your ID card to the sports office.',
      allow_reupload: false,
    });
    expect(kept.rejection?.allow_reupload).toBe(false);
    const bad = await errorOf(
      updateUserStatus('u-meera', {
        status: 'REVOKED',
        reason_code: 'PHOTO_UNCLEAR',
        reason: 'Please retake the photo.',
        allow_reupload: 'false' as unknown as boolean,
      }),
    );
    expect(bad).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
  });

  it('a student told to visit the office cannot send new photos; with permission they can', async () => {
    as('reception_admin');
    await updateUserStatus('u-student-rejected', { status: 'REVOKED' }).catch(() => undefined);
    findUser('u-student-rejected')!.allow_reupload = false;
    as('student_rejected');
    expect((await getMe())?.rejection?.allow_reupload).toBe(false);
    const refused = await errorOf(
      submitOnboarding({
        program_id: 7,
        admission_year: 2025,
        graduation_year: 2029,
        consent: true,
        terms_version: MOCK_TERMS.version,
        ...photos(),
      }),
    );
    expect(refused).toEqual({
      status: 400,
      code: 'INVALID_ONBOARDING',
      message: "You can't send new photos yourself this time. Please visit the sports office.",
    });
    expect(findUser('u-student-rejected')!.verification_status).toBe('REVOKED');

    findUser('u-student-rejected')!.allow_reupload = true;
    const sent = await submitOnboarding({
      program_id: 7,
      admission_year: 2025,
      graduation_year: 2029,
      consent: true,
      terms_version: MOCK_TERMS.version,
      ...photos(),
    });
    expect(sent.verification_status).toBe('PENDING');
  });

  it('approving clears it again', async () => {
    as('reception_admin');
    findUser('u-student-rejected')!.allow_reupload = false;
    const approved = await updateUserStatus('u-student-rejected', { status: 'APPROVED' });
    expect(approved.rejection).toBeNull();
    expect(findUser('u-student-rejected')!.allow_reupload).toBe(true);
  });
});

describe('stopping access (#42, R1)', () => {
  it('needs a typed reason: a code alone is 422 and nothing changes', async () => {
    as('reception_admin');
    const refused = await errorOf(
      updateUserStatus('u-student-approved', { status: 'REVOKED', reason_code: 'NAME_MISMATCH' }),
    );
    expect(refused).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(findUser('u-student-approved')!.verification_status).toBe('APPROVED');
  });

  it('cancels with the API reason text', async () => {
    as('reception_admin');
    await updateUserStatus('u-student-approved', { status: 'REVOKED', reason: 'You left AU.' });
    expect(OFFICE_CANCEL_REASON.accessRevoked).toBe(
      'Your access was stopped by the sports office.',
    );
    const cancelled = db.bookings.filter(
      (b) => b.user_id === 'u-student-approved' && b.status === 'CANCELLED_BY_ADMIN',
    );
    expect(cancelled.length).toBeGreaterThan(0);
    expect(new Set(cancelled.map((b) => b.cancellation_reason))).toContain(
      OFFICE_CANCEL_REASON.accessRevoked,
    );
  });
});

describe('PATCH /admin/users/{id}/verification like the API', () => {
  it('refuses a past date or one over 60 months ahead (400 VERIFICATION_EXPIRY_REQUIRED)', async () => {
    as('reception_admin');
    for (const date of [addDays(mockToday(), -1), addDays(addMonths(mockToday(), 60), 1)]) {
      const error = await errorOf(
        updateUserVerification('u-student-approved', { verified_until: date }),
      );
      expect(error).toMatchObject({ status: 400, code: 'VERIFICATION_EXPIRY_REQUIRED' });
    }
    const today = await updateUserVerification('u-student-approved', {
      verified_until: mockToday(),
    });
    expect(today.verified_until).toBe(mockToday());
  });

  it('refuses a date on a waiting or rejected student (409) and an expired one without photos (400)', async () => {
    as('reception_admin');
    const until = addDays(mockToday(), 30);
    await expect(
      errorOf(updateUserVerification('u-riya', { verified_until: until })),
    ).resolves.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });
    await expect(
      errorOf(updateUserVerification('u-student-rejected', { verified_until: until })),
    ).resolves.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });
    const expired = findUser('u-student-expired')!;
    expired.id_card_uploaded_at = null;
    expired.onboarding_complete = false;
    await expect(
      errorOf(updateUserVerification('u-student-expired', { verified_until: until })),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
    expect(findUser('u-student-expired')!.verification_status).toBe('EXPIRED');
  });

  it('checks the years together, like onboarding', async () => {
    as('reception_admin');
    // Ananya: admission 2024, graduation 2028.
    await expect(
      errorOf(updateUserVerification('u-student-approved', { graduation_year: 2023 })),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
    await expect(
      errorOf(updateUserVerification('u-student-approved', { admission_year: thisYear() + 1 })),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
    await expect(
      errorOf(updateUserVerification('u-student-approved', { graduation_year: thisYear() + 11 })),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
    const both = await updateUserVerification('u-student-approved', {
      admission_year: 2025,
      graduation_year: 2029,
    });
    expect(both).toMatchObject({ admission_year: 2025, graduation_year: 2029 });
    expect(both.verified_until).toBe('2027-05-31');
  });

  it('an empty body is 422', async () => {
    as('reception_admin');
    await expect(errorOf(updateUserVerification('u-student-approved', {}))).resolves.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
  });
});
