import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import { acceptTerms, createBooking, getMe } from '@/lib/api/endpoints';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/**
 * Trying to break agreeing again to a new privacy notice and the page's way back (22 Dec 2026):
 * bypassing the gate by URL or straight at the API, double taps, hostile server text, a hostile
 * `?next=`, modified clicks, and a server older or newer than the app.
 */

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const NEW_NOTICE = '2026-12-22';
const LABEL = 'I have read and agree to the terms and conditions and the privacy notice.';

function publishNotice(version = NEW_NOTICE) {
  db.privacyVersions.push({
    version,
    body: '## Who we are\nThe Sports Office runs the app.',
    published_at: `${version.slice(0, 10)}T10:00:00+05:30`,
    published_by_name: 'Sonia Mehta',
  });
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

const lateSlot = () => ({
  venue_id: 1,
  start_time: istDateTime(mockToday(), '16:00'),
  end_time: istDateTime(mockToday(), '17:00'),
  companions: 0,
});

describe('the gate cannot be skipped', () => {
  it.each(['/book', '/my-bookings', '/profile'])(
    'sends an approved student who owes the new notice from %s to /terms',
    async (path) => {
      publishNotice();
      const { router } = renderApp(path, { persona: 'student_approved' });
      await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' });
      expect(router.state.location.pathname).toBe('/terms');
    },
  );

  it('refuses a booking straight at the API until the student agrees, then allows it', async () => {
    publishNotice();
    setPersonaId('student_approved');
    await expect(errorOf(createBooking(lateSlot()))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: NEW_NOTICE,
    });
    expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
  });

  it('refuses an agreement to an old, future or look-alike notice version (400) and writes nothing', async () => {
    publishNotice();
    setPersonaId('student_approved');
    for (const version of ['built-in', '2099-01-01', ' 2026-12-22', '2026-12-22 ', 'BUILT-IN']) {
      await expect(
        errorOf(
          acceptTerms({
            terms_accepted: true,
            terms_version: MOCK_TERMS.version,
            privacy_version: version,
          }),
        ),
      ).resolves.toEqual({ status: 400, code: 'INVALID_ONBOARDING' });
    }
    expect(findUser('u-student-approved')!.privacy_version).toBe('built-in');
    expect((await getMe())?.terms?.must_accept).toBe(true);
  });

  it('keeps staff on the sports office pages while they owe the notice, and sends them to /terms to book', async () => {
    publishNotice();
    const view = renderApp('/admin', { persona: 'admin' });
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/admin'));
    view.unmount();
    const { router } = renderApp('/book', { persona: 'admin' });
    await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' });
    expect(router.state.location.pathname).toBe('/terms');
  });
});

describe('agreeing cannot be abused', () => {
  it('sends one request and writes one audit row for a double tap', async () => {
    publishNotice();
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms')) posts++;
    });
    const { user } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    const button = screen.getByRole('button', { name: 'Agree and continue' });
    fireEvent.click(button);
    fireEvent.click(button);

    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(posts).toBe(1);
    expect(
      db.audit.filter(
        (row) => row.action_type === 'TERMS_ACCEPTED' && row.target_id === 'u-student-approved',
      ),
    ).toHaveLength(1);
  });

  it('shows a hostile server sentence as text, never as HTML', async () => {
    publishNotice();
    server.use(
      http.post(api('/me/terms'), () =>
        HttpResponse.json(
          { error_code: 'INVALID_ONBOARDING', message: '<img src=x onerror=alert(1)>' },
          { status: 400 },
        ),
      ),
    );
    const { user } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('falls back to a plain sentence when the server sends no message', async () => {
    publishNotice();
    server.use(
      http.post(api('/me/terms'), () =>
        HttpResponse.json({ error_code: 'INVALID_ONBOARDING', message: '' }, { status: 400 }),
      ),
    );
    const { user } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeVisible();
  });

  it('still lets the student agree when the privacy notice itself fails to load', async () => {
    publishNotice();
    server.use(
      http.get(api('/privacy'), () =>
        HttpResponse.json({ error_code: 'INTERNAL', message: 'Down.' }, { status: 500 }),
      ),
    );
    const { user } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(findUser('u-student-approved')!.privacy_version).toBe(NEW_NOTICE);
  });
});

describe('a server older than the app (deployed in either order)', () => {
  it('agrees with a server that does not know the privacy notice yet (no privacy fields, no privacy_version sent)', async () => {
    const student = findUser('u-student-approved')!;
    student.terms_version = '2026-12-14';
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.get(api('/me'), () => {
        // The /me of the API before this change: no privacy_* fields in `terms`.
        const me = toMe(student);
        const { privacy_current_version, privacy_accepted_version, privacy_accepted_at, ...terms } =
          me.terms!;
        void privacy_current_version;
        void privacy_accepted_version;
        void privacy_accepted_at;
        return HttpResponse.json({ ...me, terms });
      }),
      http.post(api('/me/terms'), async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        // The old API forbids unknown fields.
        if (Object.keys(body).some((key) => key !== 'terms_accepted' && key !== 'terms_version')) {
          return HttpResponse.json(
            { error_code: 'VALIDATION_ERROR', message: 'Some details are not valid.' },
            { status: 422 },
          );
        }
        student.terms_version = MOCK_TERMS.version;
        student.terms_accepted_at = new Date().toISOString();
        return HttpResponse.json(toMe(student));
      }),
    );
    const { user } = renderApp('/terms', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Please agree to the new rules' }),
    ).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(bodies).toEqual([{ terms_accepted: true, terms_version: MOCK_TERMS.version }]);
  });
});

describe('the way back cannot be pointed elsewhere', () => {
  it('ignores a hostile ?next= (Back goes home, not to the link)', async () => {
    renderApp('/terms?next=https://evil.example/phish', { persona: 'student_approved' });

    const back = await screen.findByRole('link', { name: 'Back to sports booking' });
    expect(back).toHaveAttribute('href', '/book');
  });

  it('goes to the home page, not out of the app, when /terms was the first page opened', async () => {
    const { user, router } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('link', { name: 'Back to sports booking' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
  });

  it('leaves a modified click (new tab) to the browser', async () => {
    const { user, router } = renderApp('/profile', { persona: 'student_approved' });
    await user.click(await screen.findByRole('link', { name: /Terms and conditions/ }));
    const back = await screen.findByRole('link', { name: 'Back to sports booking' });

    fireEvent.click(back, { ctrlKey: true });

    expect(router.state.location.pathname).toBe('/terms');
  });

  it('never shows Back to a student who cannot leave yet, whatever the stage', async () => {
    publishNotice();
    for (const persona of ['student_new', 'student_approved'] as const) {
      const view = renderApp('/terms', { persona });
      await screen.findByRole('button', { name: 'Agree and continue' });
      expect(screen.queryByRole('link', { name: /Back/ })).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
