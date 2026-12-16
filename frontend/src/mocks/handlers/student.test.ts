import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isApiError } from '@/lib/api/client';
import { acceptTerms, getMe, submitOnboarding } from '@/lib/api/endpoints';
import type { Me, OnboardingInput } from '@/lib/api/types';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { toMe } from '../rules';
import { api, ensureMockCsrfCookie } from '../utils';

/**
 * jsdom's FormData/File/Blob don't work with Node's fetch (which MSW intercepts in tests), so this
 * file uses Node's own classes (browsers don't have this problem). The app's tsconfig has no Node
 * types, hence the cast.
 */
const nodeBuffer = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:buffer'): { Blob: typeof Blob; File: typeof File } };
  }
).process.getBuiltinModule('node:buffer');

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(async () => {
  resetDb();
  ensureMockCsrfCookie();
  const nodeForm = await new Response(new URLSearchParams('a=1')).formData();
  vi.stubGlobal('FormData', nodeForm.constructor);
  vi.stubGlobal('File', nodeBuffer.File);
});

const photo = (type = 'image/jpeg', bytes = 2048) =>
  new nodeBuffer.Blob([new Uint8Array(bytes)], { type });

function input(overrides: Partial<OnboardingInput> = {}): OnboardingInput {
  return {
    consent: true,
    front_image: photo(),
    back_image: photo(),
    ...overrides,
  };
}

async function messageOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return `${error.code}: ${error.message}`;
    throw error;
  }
  throw new Error('expected the request to fail');
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('expected the request to fail');
}

function as(persona: PersonaId) {
  setPersonaId(persona);
}

describe('POST /me/onboarding', () => {
  it('sends a new student to PENDING and keeps the photos', async () => {
    as('student_new');
    const me = await submitOnboarding(input());
    expect(me).toMatchObject({
      onboarding_complete: true,
      verification_status: 'PENDING',
      must_accept_terms: false,
    });
    // The programme and admission year are no longer collected.
    expect(me).not.toHaveProperty('program');
    expect(me).not.toHaveProperty('admission_year');
    const user = db.users.find((u) => u.id === 'u-student-new')!;
    expect(user.id_card_photos?.front.size).toBe(2048);
    expect(user.is_resubmission).toBe(false);
    expect(((await getMe()) as Me).verification_status).toBe('PENDING');
  });

  it('lets a rejected student resubmit and clears the old reason', async () => {
    as('student_rejected');
    const me = await submitOnboarding(input());
    expect(me.verification_status).toBe('PENDING');
    expect(me.rejection).toBeNull();
    expect(db.users.find((u) => u.id === 'u-student-rejected')!.is_resubmission).toBe(true);
  });

  it('lets an expired student re-verify', async () => {
    as('student_expired');
    const me = await submitOnboarding(input());
    expect(me.verification_status).toBe('PENDING');
  });

  it('refuses APPROVED students and staff', async () => {
    as('student_approved');
    await expect(errorOf(submitOnboarding(input()))).resolves.toEqual({
      status: 400,
      code: 'INVALID_ONBOARDING',
    });
    as('admin');
    await expect(errorOf(submitOnboarding(input()))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
  });

  it('validates the photo files', async () => {
    as('student_new');
    await expect(
      errorOf(submitOnboarding(input({ back_image: photo('image/gif') }))),
    ).resolves.toEqual({ status: 400, code: 'INVALID_ID_CARD_FILE' });
    await expect(
      errorOf(submitOnboarding(input({ front_image: photo('image/jpeg', 5 * 1024 * 1024 + 1) }))),
    ).resolves.toEqual({ status: 400, code: 'INVALID_ID_CARD_FILE' });
    // Nothing changed after the failed attempts.
    expect(db.users.find((u) => u.id === 'u-student-new')!.onboarding_complete).toBe(false);
  });

  // The pages show these messages and pick the tile from "front"/"back" in them, so the mock
  // answers exactly as backend/app/api/v1/me.py, services/onboarding.py and id_card_images.py.
  it("answers with the real API's codes and messages, in the API's order", async () => {
    /** The multipart body as the page sends it, minus `omit`. */
    function rawForm(omit: string[] = []) {
      const form = new FormData();
      const fields: Record<string, string | Blob> = {
        consent: 'true',
        front_image: photo(),
        back_image: photo(),
      };
      for (const [key, value] of Object.entries(fields)) {
        if (omit.includes(key)) continue;
        if (typeof value === 'string') form.append(key, value);
        else form.append(key, value, `${key}.jpg`);
      }
      return messageOf(apiFetch('/me/onboarding', { method: 'POST', body: form }));
    }

    as('student_new');
    await expect(rawForm(['back_image'])).resolves.toBe(
      'INVALID_ID_CARD_FILE: The back photo is missing. Please choose one.',
    );
    await expect(rawForm(['consent'])).resolves.toBe(
      'INVALID_ONBOARDING: Please tick the box to agree to us keeping your photos.',
    );
    await expect(
      messageOf(submitOnboarding(input({ front_image: photo('image/jpeg', 0) }))),
    ).resolves.toBe('INVALID_ID_CARD_FILE: The front photo is empty. Please choose a photo.');
    await expect(
      messageOf(submitOnboarding(input({ front_image: photo('image/jpeg', 5 * 1024 * 1024 + 1) }))),
    ).resolves.toBe(
      'INVALID_ID_CARD_FILE: The front photo is too big. Please use a photo under 5 MB.',
    );
    // The type error names no side (the server sniffs the bytes), so both tiles show it.
    await expect(
      messageOf(submitOnboarding(input({ back_image: photo('image/gif') }))),
    ).resolves.toBe('INVALID_ID_CARD_FILE: Please send a JPEG, PNG, WebP or HEIC photo.');

    as('student_approved');
    await expect(messageOf(submitOnboarding(input()))).resolves.toBe(
      'INVALID_ONBOARDING: Your ID is already approved.',
    );
    // The photos are read before the caller's status is checked.
    await expect(rawForm(['front_image'])).resolves.toBe(
      'INVALID_ID_CARD_FILE: The front photo is missing. Please choose one.',
    );
  });

  it('gets each photo with a file name that matches its type', async () => {
    as('student_new');
    const names: Record<string, string> = {};
    server.use(
      http.post(api('/me/onboarding'), async ({ request }) => {
        const form = await request.formData();
        for (const key of ['front_image', 'back_image']) {
          names[key] = (form.get(key) as File).name;
        }
        expect([...form.keys()].sort()).toEqual(['back_image', 'consent', 'front_image']);
        expect(form.get('consent')).toBe('true');
        return HttpResponse.json(toMe(db.users.find((u) => u.id === 'u-student-new')!));
      }),
    );
    await submitOnboarding(input({ front_image: photo('image/heic'), back_image: photo('') }));
    expect(names).toEqual({ front_image: 'front.heic', back_image: 'back.jpg' });
    await submitOnboarding(
      input({ front_image: photo('image/png'), back_image: photo('image/webp') }),
    );
    expect(names).toEqual({ front_image: 'front.png', back_image: 'back.webp' });
  });
});

describe('POST /me/onboarding without programme details', () => {
  function formWith(extra: Record<string, string>) {
    const form = new FormData();
    form.append('consent', 'true');
    form.append('front_image', photo(), 'front.jpg');
    form.append('back_image', photo(), 'back.jpg');
    for (const [key, value] of Object.entries(extra)) form.append(key, value);
    return apiFetch<Me>('/me/onboarding', { method: 'POST', body: form });
  }

  it('needs only consent and the two photos', async () => {
    as('student_new');
    const me = await formWith({});
    expect(me.verification_status).toBe('PENDING');
  });

  it('ignores old programme fields, even junk ones, and stores none of them', async () => {
    as('student_new');
    const me = await formWith({ program_id: '999', admission_year: '1990' });
    expect(me.verification_status).toBe('PENDING');
    expect(me).not.toHaveProperty('program');
    expect(me).not.toHaveProperty('admission_year');
    const user = db.users.find((u) => u.id === 'u-student-new')!;
    expect(user).not.toHaveProperty('program_id');
    expect(user).not.toHaveProperty('admission_year');
  });
});

describe('POST /me/terms/accept', () => {
  it('records the acceptance: must_accept_terms becomes false', async () => {
    as('student_terms');
    expect((await getMe())!.must_accept_terms).toBe(true);
    const me = await acceptTerms();
    expect(me).toMatchObject({ must_accept_terms: false, verification_status: 'APPROVED' });
    expect((await getMe())!.must_accept_terms).toBe(false);
    expect(db.users.find((u) => u.id === 'u-student-terms')!.terms_accepted_at).not.toBeNull();
  });

  it('accepting again is harmless and keeps the first time', async () => {
    as('student_approved');
    const first = db.users.find((u) => u.id === 'u-student-approved')!.terms_accepted_at;
    const me = await acceptTerms();
    expect(me.must_accept_terms).toBe(false);
    expect(db.users.find((u) => u.id === 'u-student-approved')!.terms_accepted_at).toBe(first);
  });

  it.each(['student_pending', 'student_new', 'student_rejected', 'student_expired'] as const)(
    'refuses a %s student (409, like the API) and records nothing',
    async (persona) => {
      as(persona);
      const before = db.users.map((u) => u.terms_accepted_at);
      await expect(errorOf(acceptTerms())).resolves.toEqual({
        status: 409,
        code: 'INVALID_STATUS_TRANSITION',
      });
      expect(db.users.map((u) => u.terms_accepted_at)).toEqual(before);
    },
  );

  it('refuses staff', async () => {
    as('admin');
    await expect(errorOf(acceptTerms())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
  });

  it('refuses a signed-out caller', async () => {
    as('signed_out');
    await expect(errorOf(acceptTerms())).resolves.toEqual({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });

  it('after an approval the terms are asked for again', async () => {
    as('student_approved');
    expect((await getMe())!.must_accept_terms).toBe(false);
    db.users.find((u) => u.id === 'u-student-approved')!.terms_accepted_at = null;
    expect((await getMe())!.must_accept_terms).toBe(true);
  });
});

describe('POST /me/onboarding with the effective status', () => {
  it('lets a student whose approval has lapsed (before the sweep) send new photos', async () => {
    as('student_approved');
    // Still APPROVED in the row, but verified_until has passed: the API reads it as EXPIRED.
    db.users.find((u) => u.id === 'u-student-approved')!.verified_until = '2020-01-01';
    const me = await submitOnboarding(input());
    expect(me.verification_status).toBe('PENDING');
  });
});

describe('GET /me', () => {
  it('sends every MeResponse key: rejection while REVOKED, [] permissions for students', async () => {
    as('student_rejected');
    const me = (await getMe())!;
    expect(me).toMatchObject({
      verification_status: 'REVOKED',
      permissions: [],
      rejection: { reason_code: 'OTHER', message: expect.stringMatching(/blurry/) as string },
    });
    expect(me).not.toHaveProperty('rejection_reason');
    expect(me.rejection?.rejected_at).toMatch(/\+05:30$/);

    as('student_approved');
    expect(await getMe()).toMatchObject({ rejection: null, permissions: [] });
  });

  it('reads an approval past verified_until as EXPIRED (effective status)', async () => {
    db.users.find((u) => u.id === 'u-student-approved')!.verified_until = '2020-01-01';
    as('student_approved');
    expect((await getMe())!.verification_status).toBe('EXPIRED');
  });

  it('sends null ID-card fields and the permission list for staff', async () => {
    as('super_admin');
    const me = (await getMe())!;
    expect(me).toMatchObject({ id_card_uploaded_at: null, rejection: null, verified_until: null });
    expect(me.permissions.length).toBeGreaterThan(0);
  });
});
