import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiFetch, isApiError, type ApiError } from '@/lib/api/client';
import { getAdminPrivacy, getPrivacy, publishAdminPrivacy } from '@/lib/api/endpoints';
import { toIstDateString } from '@/lib/time';
import { mockNow } from '../clock';
import { db, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId } from '../personas';
import { ensureMockCsrfCookie } from '../utils';

/*
 * The privacy notice mocks (21 Dec 2026) must answer like the real API (app/api/v1/privacy.py):
 * `GET /privacy` is public and says `built-in` with `body: null` before the first publication;
 * `GET`/`POST /admin/privacy` are Super admin only (manage_setup); a publish is 201, the same text
 * again a 200 no-op, and a stale `based_on_version` 409 PRIVACY_VERSION_CHANGED.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the request to fail');
}
const code = async (promise: Promise<unknown>) => {
  const error = await failure(promise);
  return { status: error.status, code: error.code };
};

const privacyAudits = () => db.audit.filter((row) => row.action_type === 'PRIVACY_PUBLISHED');

describe('GET /privacy (public)', () => {
  it('is the built-in notice (body null) before any publication, signed out too', async () => {
    setPersonaId('signed_out');
    await expect(getPrivacy()).resolves.toEqual({
      version: 'built-in',
      body: null,
      published_at: null,
    });
    const response = await fetch('/api/v1/privacy');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('is the latest published version after a publication, for every persona', async () => {
    await publishAdminPrivacy('## Who we are\nFirst.', 'built-in');
    const { notice } = await publishAdminPrivacy(
      '## Who we are\nSecond.',
      toIstDateString(mockNow()),
    );
    for (const persona of ['signed_out', 'student_new', 'student_approved', 'admin'] as const) {
      setPersonaId(persona);
      await expect(getPrivacy()).resolves.toEqual({
        version: notice.version,
        body: '## Who we are\nSecond.',
        published_at: notice.published_at,
      });
    }
  });
});

describe('GET /admin/privacy', () => {
  it('Super admin 200; Admin 403 FORBIDDEN_ROLE; student 403; signed out 401', async () => {
    await expect(getAdminPrivacy()).resolves.toEqual({
      version: 'built-in',
      body: null,
      published_at: null,
      published_by_name: null,
    });
    setPersonaId('admin');
    await expect(code(getAdminPrivacy())).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    setPersonaId('student_approved');
    await expect(code(getAdminPrivacy())).resolves.toMatchObject({ status: 403 });
    setPersonaId('signed_out');
    await expect(code(getAdminPrivacy())).resolves.toEqual({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });
});

describe('POST /admin/privacy', () => {
  it('201 publishes a new version dated by the IST day, a second one that day is ".2", with one audit row each', async () => {
    const day = toIstDateString(mockNow());
    const first = await publishAdminPrivacy('## Who we are\nVersion one.', 'built-in');
    expect(first.created).toBe(true);
    expect(first.notice).toMatchObject({
      version: day,
      body: '## Who we are\nVersion one.',
      published_by_name: 'Sonia Mehta',
    });
    const second = await publishAdminPrivacy('## Who we are\nVersion two.', day);
    expect(second).toMatchObject({ created: true, notice: { version: `${day}.2` } });

    expect(privacyAudits()).toHaveLength(2);
    // The Activity log is newest first: the first publication is the last row.
    expect(privacyAudits().at(-1)).toMatchObject({
      actor_role: 'super_admin',
      target_type: 'privacy_notice',
      target_id: day,
      details: {
        before: { version: 'built-in', body: null },
        after: { version: day, body: '## Who we are\nVersion one.' },
      },
    });
  });

  it('the same text again is a 200 no-op: no new version, no audit row', async () => {
    const { notice } = await publishAdminPrivacy('Same text.', 'built-in');
    const again = await publishAdminPrivacy('  Same text.  \r\n', notice.version);
    expect(again).toEqual({ created: false, notice });
    expect(privacyAudits()).toHaveLength(1);
  });

  it('a stale based_on_version is 409 PRIVACY_VERSION_CHANGED and writes nothing', async () => {
    await publishAdminPrivacy('Published by someone else.', 'built-in');
    const error = await failure(publishAdminPrivacy('My draft.', 'built-in'));
    expect(error).toMatchObject({ status: 409, code: 'PRIVACY_VERSION_CHANGED' });
    expect(error.message).toBe(
      'Someone else published a new privacy notice since you opened this page. Reload to see it; your changes stay in the editor.',
    );
    expect((await getPrivacy()).body).toBe('Published by someone else.');
    expect(privacyAudits()).toHaveLength(1);
  });

  it('cleans the text: Windows line endings, trimmed lines, runs of blank lines', async () => {
    const { notice } = await publishAdminPrivacy(
      '\r\n  ## Heading  \r\n\r\n\r\n\r\n  Line one  \r\n- bullet \r\n\r\n',
      'built-in',
    );
    expect(notice.body).toBe('## Heading\n\nLine one\n- bullet');
  });

  it('refuses an Admin and a student with 403, and needs sign-in and the CSRF token', async () => {
    setPersonaId('admin');
    await expect(code(publishAdminPrivacy('From an Admin.', 'built-in'))).resolves.toEqual({
      status: 403,
      code: 'FORBIDDEN_ROLE',
    });
    setPersonaId('student_approved');
    await expect(code(publishAdminPrivacy('From a student.', 'built-in'))).resolves.toMatchObject({
      status: 403,
    });
    setPersonaId('signed_out');
    await expect(code(publishAdminPrivacy('Signed out.', 'built-in'))).resolves.toMatchObject({
      status: 401,
    });

    setPersonaId('super_admin');
    const response = await fetch('/api/v1/admin/privacy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'No CSRF token.', based_on_version: 'built-in' }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error_code: string }).error_code).toBe('CSRF_FAILED');
    expect((await getPrivacy()).body).toBeNull();
    expect(privacyAudits()).toHaveLength(0);
  });

  it.each([
    ['empty text', { body: '', based_on_version: 'built-in' }],
    ['only blank lines', { body: ' \n\r\n \n', based_on_version: 'built-in' }],
    ['over 20,000 characters', { body: 'x'.repeat(20_001), based_on_version: 'built-in' }],
    ['text that is not a string', { body: ['Who we are'], based_on_version: 'built-in' }],
    ['no based_on_version', { body: 'Text.' }],
    ['an empty based_on_version', { body: 'Text.', based_on_version: '' }],
    ['a based_on_version over 20 characters', { body: 'Text.', based_on_version: 'v'.repeat(21) }],
    ['extra fields', { body: 'Text.', based_on_version: 'built-in', version: '2099-01-01' }],
  ])('refuses %s with 422 VALIDATION_ERROR and publishes nothing', async (_label, body) => {
    await expect(code(apiFetch('/admin/privacy', { method: 'POST', body }))).resolves.toEqual({
      status: 422,
      code: 'VALIDATION_ERROR',
    });
    expect((await getPrivacy()).body).toBeNull();
  });

  it('accepts exactly 20,000 characters', async () => {
    const { created, notice } = await publishAdminPrivacy('x'.repeat(20_000), 'built-in');
    expect(created).toBe(true);
    expect(notice.body).toHaveLength(20_000);
  });

  it('stores HTML as plain text and never returns markup it did not get', async () => {
    const html = '<img src=x onerror=alert(1)><script>alert(1)</script>';
    const { notice } = await publishAdminPrivacy(html, 'built-in');
    expect(notice.body).toBe(html);
    expect((await getPrivacy()).body).toBe(html);
  });
});

describe('the mock keeps its publications per test (resetDb)', () => {
  it('resetDb forgets every published notice, as it forgets published terms', async () => {
    await publishAdminPrivacy('A notice from an earlier test.', 'built-in');
    expect((await getPrivacy()).body).toBe('A notice from an earlier test.');

    resetDb();

    await expect(getPrivacy()).resolves.toEqual({
      version: 'built-in',
      body: null,
      published_at: null,
    });
    // ...so the next publication is the first again, based on the built-in notice.
    await expect(publishAdminPrivacy('Fresh.', 'built-in')).resolves.toMatchObject({
      created: true,
    });
  });
});
