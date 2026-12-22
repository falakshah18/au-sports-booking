import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acceptTerms,
  getAdminStudent,
  getMe,
  submitOnboarding,
  updateUserStatus,
} from '@/lib/api/endpoints';
import { addDays } from '@/lib/time';
import { mockToday } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { findUser } from '../rules';
import { MOCK_TERMS } from '../terms';
import { ensureMockCsrfCookie } from '../utils';

/* #43 on the mock, as the API: G16's previous_rejection and /me's expired_on + count. */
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

const photo = () => new nodeBuffer.Blob([new Uint8Array(2048)], { type: 'image/jpeg' });

describe('previous_rejection (G16)', () => {
  it('a rejected student who re-uploads keeps the reason for the approver until approved', async () => {
    setPersonaId('admin');
    const rejected = await updateUserStatus('u-student-rejected', {
      status: 'APPROVED',
    }).then(() =>
      updateUserStatus('u-student-rejected', {
        status: 'REVOKED',
        reason: 'Your ID card has expired.',
        allow_reupload: true,
      }),
    );
    expect(rejected.previous_rejection).toBeNull();

    setPersonaId('student_rejected');
    // The rules come before the photos, every time: they accept for this application first.
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    const me = await submitOnboarding({
      consent: true,
      front_image: photo(),
      back_image: photo(),
    });
    expect(me.rejection).toBeNull();

    setPersonaId('admin');
    const item = await getAdminStudent('u-student-rejected');
    expect(item.verification_status).toBe('PENDING');
    expect(item.rejection).toBeNull();
    expect(item.previous_rejection).toMatchObject({
      reason_code: 'OTHER',
      message: 'Your ID card has expired.',
      allow_reupload: true,
    });
    const approved = await updateUserStatus('u-student-rejected', { status: 'APPROVED' });
    expect(approved.previous_rejection).toBeNull();
  });

  it('is null for students never turned down', async () => {
    setPersonaId('admin');
    expect((await getAdminStudent('u-riya')).previous_rejection).toBeNull();
    expect((await getAdminStudent('u-student-approved')).previous_rejection).toBeNull();
  });
});

describe('GET /me for an expired student (#43)', () => {
  it('sends expired_on and how many later bookings the expiry cancelled', async () => {
    setPersonaId('student_expired');
    const me = await getMe();
    expect(me?.expired_on).toBe(addDays(mockToday(), -1));
    const count = db.bookings.filter(
      (b) =>
        b.user_id === 'u-student-expired' &&
        b.status === 'CANCELLED_BY_ADMIN' &&
        b.cancellation_reason === 'VERIFICATION_EXPIRED' &&
        b.booking_date > me!.expired_on!,
    ).length;
    expect(count).toBeGreaterThan(0);
    expect(me?.cancelled_after_expiry_count).toBe(count);
  });

  it('sends null and 0 when not expired (and for staff)', async () => {
    setPersonaId('student_approved');
    expect(await getMe()).toMatchObject({ expired_on: null, cancelled_after_expiry_count: 0 });
    setPersonaId('admin');
    expect(await getMe()).toMatchObject({ expired_on: null, cancelled_after_expiry_count: 0 });
    expect(findUser('u-student-expired')).toBeDefined();
  });
});
