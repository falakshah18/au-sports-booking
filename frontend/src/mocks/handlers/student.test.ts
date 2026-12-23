import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isApiError } from '@/lib/api/client';
import { acceptTerms, getMe, submitOnboarding } from '@/lib/api/endpoints';
import type { Me, OnboardingInput } from '@/lib/api/types';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { mockNow } from '../clock';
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

/** The students who send photos in these tests accepted the current rules just before (ADR-014). */
function acceptedTheRules(ids = ['u-student-new', 'u-student-rejected', 'u-student-expired']) {
  for (const id of ids) {
    const student = db.users.find((u) => u.id === id)!;
    student.terms_accepted_at = mockNow().toISOString();
    student.terms_version = MOCK_TERMS.version;
    student.privacy_accepted_at = student.terms_accepted_at;
    student.privacy_version = 'built-in';
  }
}

describe('POST /me/onboarding', () => {
  beforeEach(() => acceptedTheRules());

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
    // The type error now names the side too (id_card_images.py, raters 22 Dec 2026), so only the
    // photo the server refused is marked.
    await expect(
      messageOf(submitOnboarding(input({ back_image: photo('image/gif') }))),
    ).resolves.toBe(
      "INVALID_ID_CARD_FILE: The back photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.",
    );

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

describe('POST /me/onboarding needs the rules first (ADR-014, 18 Dec 2026)', () => {
  const REFUSAL = {
    status: 403,
    code: 'TERMS_NOT_ACCEPTED',
  };

  it.each(['student_new', 'student_rejected', 'student_expired'] as const)(
    'refuses photos from a %s student who has not accepted for this application, and stores nothing',
    async (persona) => {
      as(persona);
      const before = JSON.stringify(
        db.users.map((u) => [u.id, u.verification_status, u.id_card_uploaded_at]),
      );
      await expect(errorOf(submitOnboarding(input()))).resolves.toEqual(REFUSAL);
      expect(
        JSON.stringify(db.users.map((u) => [u.id, u.verification_status, u.id_card_uploaded_at])),
      ).toEqual(before);
    },
  );

  it('lets the same student send photos after accepting, and a re-upload needs no second tick', async () => {
    as('student_rejected');
    await expect(errorOf(submitOnboarding(input()))).resolves.toEqual(REFUSAL);
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    await expect(submitOnboarding(input())).resolves.toMatchObject({
      verification_status: 'PENDING',
    });
    // Still waiting: swapping the photos is the same application, so no new acceptance is due.
    await expect(submitOnboarding(input())).resolves.toMatchObject({
      verification_status: 'PENDING',
    });
  });

  it('asks again for a later application: rejected after sending, the student accepts once more', async () => {
    as('student_new');
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    await submitOnboarding(input());
    const student = db.users.find((u) => u.id === 'u-student-new')!;
    student.verification_status = 'REVOKED';
    // A minute later, so the rejection can never tie with the acceptance on the same millisecond.
    student.rejected_at = new Date(mockNow().getTime() + 60_000).toISOString();
    expect((await getMe())!.terms?.must_accept).toBe(true);
    await expect(errorOf(submitOnboarding(input()))).resolves.toEqual(REFUSAL);
  });

  it('ignores a terms tick sent inside the upload form', async () => {
    as('student_new');
    const form = new FormData();
    form.append('consent', 'true');
    form.append('terms_accepted', 'true');
    form.append('terms_version', MOCK_TERMS.version);
    form.append('front_image', photo(), 'front.jpg');
    form.append('back_image', photo(), 'back.jpg');
    await expect(
      errorOf(apiFetch('/me/onboarding', { method: 'POST', body: form })),
    ).resolves.toEqual(REFUSAL);
  });
});

describe('POST /me/onboarding without programme details', () => {
  beforeEach(() => acceptedTheRules());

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
    // A `terms_accepted` field in the upload is ignored: the acceptance is `POST /me/terms`'s alone
    // and the upload leaves it as it was (ADR-014).
    expect(user.terms_version).toBe(MOCK_TERMS.version);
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
  beforeEach(() => acceptedTheRules(['u-student-approved']));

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

describe('terms and conditions (ADR-014), as the API answers', () => {
  const user = (id: string) => db.users.find((u) => u.id === id)!;
  const termsAudits = (id: string) =>
    db.audit.filter((row) => row.action_type === 'TERMS_ACCEPTED' && row.target_id === id);
  const accept = (version: string = MOCK_TERMS.version) =>
    acceptTerms({ terms_accepted: true, terms_version: version, privacy_version: 'built-in' });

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

  it('says in GET /me who must accept: whoever has not accepted this application or this version', async () => {
    const mustAccept = async (persona: PersonaId) => {
      as(persona);
      return (await getMe())!.terms?.must_accept;
    };
    // Rules published since they accepted: anyone, an approved student included.
    await expect(mustAccept('student_terms')).resolves.toBe(true);
    // Before the photos, every time: new, rejected and expired students accept before sending.
    await expect(mustAccept('student_new')).resolves.toBe(true);
    await expect(mustAccept('student_rejected')).resolves.toBe(true);
    await expect(mustAccept('student_expired')).resolves.toBe(true);
    // Waiting and approved students accepted this version before their photos.
    await expect(mustAccept('student_pending')).resolves.toBe(false);
    await expect(mustAccept('student_approved')).resolves.toBe(false);
    // Staff who book (ADR-017): owed until they accept the current version (Sonia never has).
    await expect(mustAccept('super_admin')).resolves.toBe(true);
    await expect(mustAccept('admin')).resolves.toBe(false);
    as('student_approved');
    const me = (await getMe())!;
    expect(me).not.toHaveProperty('must_accept_terms');
    expect(me.terms).toMatchObject({
      current_version: MOCK_TERMS.version,
      accepted_version: MOCK_TERMS.version,
    });
  });

  it('records the acceptance with its version and one audit row', async () => {
    as('student_terms');
    const me = await accept();
    expect(me.terms).toMatchObject({ accepted_version: MOCK_TERMS.version, must_accept: false });
    expect(me.terms?.accepted_at).toMatch(/\+05:30$/);
    const [row, ...rest] = termsAudits('u-student-terms');
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      actor_id: 'u-student-terms',
      details: {
        before: { terms_version: '2026-12-14', privacy_version: 'built-in' },
        after: { terms_version: MOCK_TERMS.version, privacy_version: 'built-in' },
      },
    });
  });

  it('refuses another version (400) and a body that is not a plain tick (422)', async () => {
    as('student_terms');
    const before = user('u-student-terms').terms_accepted_at;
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
      // The privacy notice version is required too (22 Dec 2026), and must be a short string.
      { terms_accepted: true, terms_version: MOCK_TERMS.version },
      { terms_accepted: true, terms_version: MOCK_TERMS.version, privacy_version: '' },
      { terms_accepted: true, terms_version: MOCK_TERMS.version, privacy_version: 'x'.repeat(21) },
      { terms_accepted: true, terms_version: MOCK_TERMS.version, privacy_version: 7 },
      { terms_accepted: true, terms_version: MOCK_TERMS.version, privacy_version: null },
    ]) {
      await expect(errorOf(post(body))).resolves.toEqual({
        status: 422,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(user('u-student-terms').terms_accepted_at).toBe(before);
  });

  it.each(['student_pending', 'student_new', 'student_rejected', 'student_expired'] as const)(
    'lets a %s student accept at any status, which never changes the status',
    async (persona) => {
      as(persona);
      const status = (await getMe())!.verification_status;
      const me = await accept();
      expect(me.terms).toMatchObject({ accepted_version: MOCK_TERMS.version, must_accept: false });
      expect(me.verification_status).toBe(status);
    },
  );

  it('lets staff who book accept (ADR-017), with one audit row', async () => {
    as('super_admin');
    const me = await accept();
    expect(me.terms).toMatchObject({ accepted_version: MOCK_TERMS.version, must_accept: false });
    expect(me.can_book).toBe(true);
    expect(termsAudits('u-sonia')).toHaveLength(1);
  });

  it('refuses a personal-account Super admin and a signed-out caller', async () => {
    user('u-sonia').email = 'sonia.personal@gmail.com';
    as('super_admin');
    expect((await getMe())!).toMatchObject({ can_book: false, terms: null });
    await expect(errorOf(accept())).resolves.toEqual({ status: 403, code: 'FORBIDDEN_ROLE' });
    expect(user('u-sonia').terms_accepted_at).toBeNull();
    as('signed_out');
    await expect(errorOf(accept())).resolves.toEqual({ status: 401, code: 'UNAUTHENTICATED' });
  });

  it('does not ask an approved student again after an approval or renewal, only for new rules', async () => {
    as('student_approved');
    expect((await getMe())!.terms?.must_accept).toBe(false);
    // The acceptance was given before the photos; the approval keeps it.
    const ananya = user('u-student-approved');
    ananya.approved_at = mockNow().toISOString();
    expect((await getMe())!.terms?.must_accept).toBe(false);
    // An expired student renewing must accept again for the renewal.
    as('student_expired');
    expect((await getMe())!.terms?.must_accept).toBe(true);
    await accept();
    expect((await getMe())!.terms?.must_accept).toBe(false);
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
