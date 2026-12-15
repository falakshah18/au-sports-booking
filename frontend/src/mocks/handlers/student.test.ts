import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isApiError } from '@/lib/api/client';
import { getMe, submitOnboarding } from '@/lib/api/endpoints';
import type { Me, OnboardingInput } from '@/lib/api/types';
import { mockToday } from '../clock';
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
    program_id: 1,
    admission_year: 2025,
    graduation_year: 2029,
    consent: true,
    terms_version: MOCK_TERMS.version,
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
      admission_year: 2025,
      graduation_year: 2029,
      program: { id: 1, name: 'BTech' },
    });
    const user = db.users.find((u) => u.id === 'u-student-new')!;
    expect(user.graduation_year).toBe(2029);
    expect(user.id_card_photos?.front.size).toBe(2048);
    expect(user.is_resubmission).toBe(false);
    expect(((await getMe()) as Me).verification_status).toBe('PENDING');
  });

  it('lets a rejected student resubmit and clears the old reason', async () => {
    as('student_rejected');
    const me = await submitOnboarding(input({ program_id: 7 }));
    expect(me.verification_status).toBe('PENDING');
    expect(me.rejection).toBeNull();
    expect(db.users.find((u) => u.id === 'u-student-rejected')!.is_resubmission).toBe(true);
  });

  it('lets an expired student re-verify', async () => {
    as('student_expired');
    const me = await submitOnboarding(
      input({ program_id: 4, admission_year: 2022, graduation_year: 2026 }),
    );
    expect(me.verification_status).toBe('PENDING');
    expect(me.graduation_year).toBe(2026);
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
    as('reception_admin');
    await expect(errorOf(submitOnboarding(input()))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
  });

  it('validates the programme, the year and the photo files', async () => {
    as('student_new');
    await expect(errorOf(submitOnboarding(input({ program_id: 999 })))).resolves.toEqual({
      status: 400,
      code: 'INVALID_ONBOARDING',
    });
    await expect(errorOf(submitOnboarding(input({ admission_year: 1970 })))).resolves.toEqual({
      status: 400,
      code: 'INVALID_ONBOARDING',
    });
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
        program_id: '1',
        admission_year: '2025',
        graduation_year: '2029',
        consent: 'true',
        terms_accepted: 'true',
        terms_version: MOCK_TERMS.version,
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
    await expect(rawForm(['terms_accepted'])).resolves.toBe(
      'INVALID_ONBOARDING: Please tick the box to accept the terms and conditions.',
    );
    await expect(messageOf(submitOnboarding(input({ program_id: 999 })))).resolves.toBe(
      'INVALID_ONBOARDING: Choose your programme from the list.',
    );
    await expect(messageOf(submitOnboarding(input({ admission_year: 1970 })))).resolves.toBe(
      'INVALID_ONBOARDING: Choose the year you joined AU.',
    );
    const newest = Number(mockToday().slice(0, 4)) + 10;
    const graduationMessage = `INVALID_ONBOARDING: Pick your graduation year: from your enrolment year to ${newest}.`;
    await expect(rawForm(['graduation_year'])).resolves.toBe(graduationMessage);
    await expect(messageOf(submitOnboarding(input({ graduation_year: 2024 })))).resolves.toBe(
      graduationMessage,
    );
    await expect(messageOf(submitOnboarding(input({ graduation_year: newest + 1 })))).resolves.toBe(
      graduationMessage,
    );
    // Checked after the admission year and before consent, like validate_onboarding_details.
    await expect(
      messageOf(submitOnboarding(input({ admission_year: 1970, graduation_year: 1980 }))),
    ).resolves.toBe('INVALID_ONBOARDING: Choose the year you joined AU.');
    await expect(rawForm(['graduation_year', 'consent'])).resolves.toBe(graduationMessage);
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
        expect([...form.keys()].sort()).toEqual([
          'admission_year',
          'back_image',
          'consent',
          'front_image',
          'graduation_year',
          'program_id',
          'terms_accepted',
          'terms_version',
        ]);
        expect(form.get('graduation_year')).toBe('2029');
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

describe('POST /me/onboarding: hostile fields read exactly as the API reads them', () => {
  /** A raw multipart body: `fields` may repeat a name (each value is appended in order). */
  function send(fields: Array<[string, string]>) {
    const form = new FormData();
    for (const [key, value] of fields) form.append(key, value);
    form.append('front_image', photo(), 'front.jpg');
    form.append('back_image', photo(), 'back.jpg');
    return apiFetch<Me>('/me/onboarding', { method: 'POST', body: form });
  }
  const base = (overrides: Record<string, string> = {}): Array<[string, string]> =>
    Object.entries({
      program_id: '1',
      admission_year: '2025',
      graduation_year: '2029',
      consent: 'true',
      terms_accepted: 'true',
      terms_version: MOCK_TERMS.version,
      ...overrides,
    });
  const newest = () => Number(mockToday().slice(0, 4)) + 10;

  // `_int_field` (me.py) takes 1-9 plain ASCII digits after trimming; Number() takes far more.
  it.each([
    '2029.0',
    '2.029e3',
    '0x7ed',
    '+2029',
    '2029 ',
    ' 2029',
    '\u0662\u0660\u0662\u0669',
    '',
    'true',
  ])('graduation_year %j: same answer as the API', async (value) => {
    as('student_new');
    const plain = /^\s*[0-9]{1,9}\s*$/.test(value);
    if (plain) {
      await expect(send(base({ graduation_year: value }))).resolves.toMatchObject({
        graduation_year: 2029,
      });
    } else {
      await expect(messageOf(send(base({ graduation_year: value })))).resolves.toBe(
        `INVALID_ONBOARDING: Pick your graduation year: from your enrolment year to ${newest()}.`,
      );
    }
  });

  it.each(['2025.0', '2.025e3', '0x7e9', '+2025'])(
    'admission_year %j is refused like the API (not read as 2025)',
    async (value) => {
      as('student_new');
      await expect(messageOf(send(base({ admission_year: value })))).resolves.toBe(
        'INVALID_ONBOARDING: Choose the year you joined AU.',
      );
    },
  );

  it.each(['1.0', '0x1', '+1', '1e0'])('program_id %j is refused like the API', async (value) => {
    as('student_new');
    await expect(messageOf(send(base({ program_id: value })))).resolves.toBe(
      'INVALID_ONBOARDING: Choose your programme from the list.',
    );
  });

  // Starlette's FormData.get returns the LAST value of a repeated field; the browser's the first.
  it('uses the last value of a repeated field, as the API does', async () => {
    as('student_new');
    const repeated = (key: string, first: string, last: string) =>
      base().flatMap(([k, v]): Array<[string, string]> =>
        k === key
          ? [
              [k, first],
              [k, last],
            ]
          : [[k, v]],
      );
    await expect(messageOf(send(repeated('graduation_year', '2029', '1900')))).resolves.toBe(
      `INVALID_ONBOARDING: Pick your graduation year: from your enrolment year to ${newest()}.`,
    );
    await expect(messageOf(send(repeated('consent', 'true', 'false')))).resolves.toBe(
      'INVALID_ONBOARDING: Please tick the box to agree to us keeping your photos.',
    );
    await expect(messageOf(send(repeated('terms_accepted', 'true', 'false')))).resolves.toBe(
      'INVALID_ONBOARDING: Please tick the box to accept the terms and conditions.',
    );
    await expect(send(repeated('graduation_year', '1900', '2030'))).resolves.toMatchObject({
      graduation_year: 2030,
    });
  });

  it('accepts the boundaries and keeps a lapsed date untouched', async () => {
    as('student_expired');
    const before = db.users.find((u) => u.id === 'u-student-expired')!.verified_until;
    await expect(
      send(base({ admission_year: '2025', graduation_year: String(newest()) })),
    ).resolves.toMatchObject({ graduation_year: newest(), verified_until: before });
    as('student_new');
    await expect(
      send(base({ admission_year: '2025', graduation_year: '2025' })),
    ).resolves.toMatchObject({ graduation_year: 2025 });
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

  it('sends graduation_year like admission_year: null until given, and for staff', async () => {
    as('student_new');
    expect(await getMe()).toMatchObject({ admission_year: null, graduation_year: null });
    as('student_approved');
    const approved = (await getMe())!;
    expect(approved).toHaveProperty('graduation_year');
    expect(approved.graduation_year).toBeGreaterThanOrEqual(approved.admission_year!);
    as('super_admin');
    expect(await getMe()).toMatchObject({ admission_year: null, graduation_year: null });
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

describe('terms and conditions (#150), as the API answers', () => {
  const user = (id: string) => db.users.find((u) => u.id === id)!;
  const termsAudits = (id: string) =>
    db.audit.filter((row) => row.action_type === 'TERMS_ACCEPTED' && row.target_id === id);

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

  it('says in GET /me who must accept: new and expired yes, rejected and approved no', async () => {
    const mustAccept = async (persona: PersonaId) => {
      as(persona);
      return (await getMe())!.terms?.must_accept;
    };
    await expect(mustAccept('student_new')).resolves.toBe(true);
    await expect(mustAccept('student_expired')).resolves.toBe(true);
    await expect(mustAccept('student_rejected')).resolves.toBe(false);
    await expect(mustAccept('student_pending')).resolves.toBe(false);
    await expect(mustAccept('student_approved')).resolves.toBe(false);
    as('super_admin');
    expect((await getMe())!.terms).toBeNull();
    as('student_approved');
    expect((await getMe())!.terms).toMatchObject({
      current_version: MOCK_TERMS.version,
      accepted_version: MOCK_TERMS.version,
    });
  });

  it('records the tick with its version and one audit row, the student as the actor', async () => {
    as('student_new');
    const me = await submitOnboarding(input());
    expect(me.terms).toMatchObject({ accepted_version: MOCK_TERMS.version, must_accept: false });
    expect(me.terms?.accepted_at).toMatch(/\+05:30$/);
    const [row, ...rest] = termsAudits('u-student-new');
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      actor_id: 'u-student-new',
      details: { before: { terms_version: null }, after: { terms_version: MOCK_TERMS.version } },
    });
  });

  it('lets a rejected registration be sent again without ticking, keeping the acceptance', async () => {
    as('student_rejected');
    const before = user('u-student-rejected').terms_accepted_at;
    const me = await submitOnboarding(input({ program_id: 7, terms_version: null }));
    expect(me.verification_status).toBe('PENDING');
    expect(user('u-student-rejected').terms_accepted_at).toBe(before);
    expect(termsAudits('u-student-rejected')).toEqual([]);
  });

  it('asks again at a renewal and refuses a tick for any other version', async () => {
    as('student_expired');
    const renewal = { program_id: 4, admission_year: 2022, graduation_year: 2026 };
    await expect(
      messageOf(submitOnboarding(input({ ...renewal, terms_version: null }))),
    ).resolves.toBe('INVALID_ONBOARDING: Please tick the box to accept the terms and conditions.');
    await expect(
      messageOf(submitOnboarding(input({ ...renewal, terms_version: '2026-01-01' }))),
    ).resolves.toBe(
      'INVALID_ONBOARDING: The terms and conditions have changed. Please read them again and tick the box.',
    );
    expect(user('u-student-expired').verification_status).not.toBe('PENDING');
    await expect(submitOnboarding(input(renewal))).resolves.toMatchObject({
      verification_status: 'PENDING',
    });
  });

  it('refuses a form with more than seven text fields, like the API', async () => {
    as('student_new');
    const form = new FormData();
    for (const [key, value] of Object.entries({
      program_id: '1',
      admission_year: '2025',
      graduation_year: '2029',
      consent: 'true',
      terms_accepted: 'true',
      terms_version: MOCK_TERMS.version,
      extra_one: '1',
      extra_two: '2',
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
