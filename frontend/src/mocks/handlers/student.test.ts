import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isApiError } from '@/lib/api/client';
import { acceptTerms, getMe, submitOnboarding } from '@/lib/api/endpoints';
import type { Me, OnboardingInput } from '@/lib/api/types';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { toMe } from '../rules';
import { MOCK_TERMS } from '../terms';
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
    // Informational only (ADR-012): the lapsed date is kept as it was.
    expect(me.verified_until).toBe(
      db.users.find((u) => u.id === 'u-student-expired')!.verified_until,
    );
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
  /** A raw multipart body: `fields` may repeat a name (each value is appended in order). */
  function send(fields: Array<[string, string]>) {
    const form = new FormData();
    for (const [key, value] of fields) form.append(key, value);
    form.append('front_image', photo(), 'front.jpg');
    form.append('back_image', photo(), 'back.jpg');
    return apiFetch<Me>('/me/onboarding', { method: 'POST', body: form });
  }

  it('needs only consent and the two photos', async () => {
    as('student_new');
    const me = await send([['consent', 'true']]);
    expect(me.verification_status).toBe('PENDING');
  });

  it('ignores old programme and terms fields, even junk ones, and stores none of them', async () => {
    as('student_new');
    const me = await send([
      ['consent', 'true'],
      ['program_id', '999'],
      ['admission_year', '1990'],
      ['terms_accepted', 'true'],
    ]);
    expect(me.verification_status).toBe('PENDING');
    expect(me).not.toHaveProperty('program');
    expect(me).not.toHaveProperty('admission_year');
    expect(me).not.toHaveProperty('graduation_year');
    const user = db.users.find((u) => u.id === 'u-student-new')!;
    expect(user).not.toHaveProperty('program_id');
    expect(user).not.toHaveProperty('admission_year');
    // The terms are accepted after the approval, never at registration (ADR-013).
    expect(user.terms_accepted_at).toBeNull();
    expect(me.terms?.must_accept).toBe(false);
  });

  // Starlette's FormData.get returns the LAST value of a repeated field; the browser's the first.
  it('uses the last value of a repeated field, as the API does', async () => {
    as('student_new');
    await expect(
      messageOf(
        send([
          ['consent', 'true'],
          ['consent', 'false'],
        ]),
      ),
    ).resolves.toBe('INVALID_ONBOARDING: Please tick the box to agree to us keeping your photos.');
    await expect(
      send([
        ['consent', 'false'],
        ['consent', 'true'],
      ]),
    ).resolves.toMatchObject({ verification_status: 'PENDING' });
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

describe('terms and conditions (ADR-013), as the API answers', () => {
  const user = (id: string) => db.users.find((u) => u.id === id)!;
  const termsAudits = (id: string) =>
    db.audit.filter((row) => row.action_type === 'TERMS_ACCEPTED' && row.target_id === id);
  const accept = (version: string = MOCK_TERMS.version) =>
    acceptTerms({ terms_accepted: true, terms_version: version });

  it('serves the current terms to anyone signed in, and 401 when signed out', async () => {
    for (const persona of ['student_new', 'student_approved', 'super_admin'] as const) {
      as(persona);
      await expect(apiFetch('/terms')).resolves.toEqual(MOCK_TERMS);
    }
    as('signed_out');
    await expect(errorOf(apiFetch('/terms'))).resolves.toEqual({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });

  it('says in GET /me who must accept: only an approved student who has not accepted yet', async () => {
    const mustAccept = async (persona: PersonaId) => {
      as(persona);
      return (await getMe())!.terms?.must_accept;
    };
    await expect(mustAccept('student_terms')).resolves.toBe(true);
    await expect(mustAccept('student_new')).resolves.toBe(false);
    await expect(mustAccept('student_pending')).resolves.toBe(false);
    await expect(mustAccept('student_rejected')).resolves.toBe(false);
    await expect(mustAccept('student_expired')).resolves.toBe(false);
    await expect(mustAccept('student_approved')).resolves.toBe(false);
    as('super_admin');
    expect((await getMe())!.terms).toBeNull();
    as('student_approved');
    const me = (await getMe())!;
    expect(me).not.toHaveProperty('must_accept_terms');
    expect(me.terms).toMatchObject({
      current_version: MOCK_TERMS.version,
      accepted_version: MOCK_TERMS.version,
    });
  });

  it('records the acceptance after the approval, with its version and one audit row', async () => {
    as('student_terms');
    const me = await accept();
    expect(me.terms).toMatchObject({ accepted_version: MOCK_TERMS.version, must_accept: false });
    expect(me.terms?.accepted_at).toMatch(/\+05:30$/);
    expect(user('u-student-terms').terms_accepted_at).not.toBeNull();
    const [row, ...rest] = termsAudits('u-student-terms');
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      actor_id: 'u-student-terms',
      details: { before: { terms_version: null }, after: { terms_version: MOCK_TERMS.version } },
    });
  });

  it('refuses another version (400) and a body that is not a plain tick (422)', async () => {
    as('student_terms');
    await expect(messageOf(accept('2026-01-01'))).resolves.toBe(
      'INVALID_ONBOARDING: The terms and conditions have changed. Please read them again and tick the box.',
    );
    const post = (body: unknown) => apiFetch('/me/terms', { method: 'POST', body });
    for (const body of [
      {},
      { terms_accepted: false, terms_version: MOCK_TERMS.version },
      { terms_accepted: 'true', terms_version: MOCK_TERMS.version },
      { terms_accepted: true },
      { terms_accepted: true, terms_version: MOCK_TERMS.version, extra: 1 },
    ]) {
      await expect(errorOf(post(body))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(user('u-student-terms').terms_accepted_at).toBeNull();
  });

  it.each(['student_pending', 'student_new', 'student_rejected', 'student_expired'] as const)(
    'refuses a %s student (409, like the API) and records nothing',
    async (persona) => {
      as(persona);
      const before = db.users.map((u) => u.terms_accepted_at);
      await expect(errorOf(accept())).resolves.toEqual({
        status: 409,
        code: 'INVALID_STATUS_TRANSITION',
      });
      expect(db.users.map((u) => u.terms_accepted_at)).toEqual(before);
    },
  );

  it('refuses staff and a signed-out caller', async () => {
    as('admin');
    await expect(errorOf(accept())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    as('signed_out');
    await expect(errorOf(accept())).resolves.toEqual({ status: 401, code: 'UNAUTHENTICATED' });
  });

  it('asks again after every approval and renewal, not before', async () => {
    as('student_approved');
    expect((await getMe())!.terms?.must_accept).toBe(false);
    // A new approval (or a renewal, any route) clears the acceptance.
    user('u-student-approved').terms_accepted_at = null;
    user('u-student-approved').terms_version = null;
    expect((await getMe())!.terms?.must_accept).toBe(true);
  });

  it('asks an approved student again when new rules are published', async () => {
    as('student_approved');
    user('u-student-approved').terms_version = '2025-01-01';
    expect((await getMe())!.terms).toMatchObject({
      accepted_version: '2025-01-01',
      must_accept: true,
    });
  });

  it('refuses a form with more than seven text fields, like the API', async () => {
    as('student_new');
    const form = new FormData();
    for (const [key, value] of Object.entries({
      consent: 'true',
      a: '1',
      b: '2',
      c: '3',
      d: '4',
      e: '5',
      f: '6',
      g: '7',
    })) {
      form.append(key, value);
    }
    form.append('front_image', photo(), 'front.jpg');
    form.append('back_image', photo(), 'back.jpg');
    await expect(
      messageOf(apiFetch('/me/onboarding', { method: 'POST', body: form })),
    ).resolves.toBe("INVALID_ONBOARDING: We couldn't read that form. Please try again.");
  });
});
