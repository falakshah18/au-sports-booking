import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS, publishMockTerms } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/**
 * Agreeing again when the privacy notice changes (product owner, 22 Dec 2026, amending ADR-019):
 * the same tick on /terms agrees to the terms and the privacy notice, and a new notice brings
 * everyone back to it before their next booking. Plus the page's way back (22 Dec 2026).
 */

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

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

/** Every `POST /me/terms` body the page sends, passed on to the mock API. */
function spyOnAccept(): unknown[] {
  const bodies: unknown[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms')) {
      void request
        .clone()
        .json()
        .then((body: unknown) => bodies.push(body));
    }
  });
  return bodies;
}

describe('a new privacy notice on /terms', () => {
  it('sends an approved student to /terms, says the notice changed, and agrees to both', async () => {
    publishNotice();
    const bodies = spyOnAccept();
    const { user, router } = renderApp('/book', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Please agree to the new privacy notice',
      }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/terms');
    expect(
      screen.getByText(
        'The privacy notice has changed. Read it and agree to carry on: booking and your bookings open again once you do.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Read the privacy notice' })).toHaveAttribute(
      'href',
      '/privacy',
    );

    await user.click(screen.getByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(router.state.location.pathname).toBe('/book');
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          terms_accepted: true,
          terms_version: MOCK_TERMS.version,
          privacy_version: NEW_NOTICE,
        },
      ]),
    );
    expect(findUser('u-student-approved')!.privacy_version).toBe(NEW_NOTICE);
  });

  it('names both texts when the rules and the notice both changed', async () => {
    publishNotice();
    publishMockTerms(['Be kind.'], 'Sonia Mehta', new Date('2026-12-22T05:00:00Z'));
    renderApp('/terms', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Please agree to the new rules and privacy notice',
      }),
    ).toBeVisible();
  });

  it('keeps the rules wording when only the rules changed', async () => {
    publishMockTerms(['Be kind.'], 'Sonia Mehta', new Date('2026-12-22T05:00:00Z'));
    renderApp('/terms', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Please agree to the new rules' }),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: LABEL })).toBeVisible();
  });

  it('asks a student who never agreed to a notice (from before the change) once', async () => {
    const student = findUser('u-student-approved')!;
    student.privacy_accepted_at = null;
    student.privacy_version = null;
    const { router } = renderApp('/book', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Please agree to the new privacy notice',
      }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/terms');
  });

  it('offers a waiting student the new notice without moving them out of the queue', async () => {
    publishNotice();
    renderApp('/terms', { persona: 'student_pending' });

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Agree to the new privacy notice' }),
    ).toBeVisible();
    expect(screen.getByText(/you keep your place in the queue/)).toBeVisible();
  });

  it('shows the server message and recovers when a notice is published while the page is open', async () => {
    const student = findUser('u-student-approved')!;
    student.privacy_version = null;
    student.privacy_accepted_at = null;
    const bodies = spyOnAccept();
    const { user, router } = renderApp('/terms', { persona: 'student_approved' });
    // Opened while "built-in" was current ...
    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    // ... and a Super admin publishes before the student agrees.
    publishNotice();
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    expect(
      await screen.findByText(
        'The privacy notice has changed. Please read it again and tick the box.',
      ),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/terms');
    expect(student.privacy_version).toBeNull();

    // The page reloads the session, so the next tick agrees to the version now current.
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(student.privacy_version).toBe(NEW_NOTICE);
    await waitFor(() =>
      expect(bodies.map((body) => (body as { privacy_version: string }).privacy_version)).toEqual([
        'built-in',
        NEW_NOTICE,
      ]),
    );
  });

  it('refuses the old app body that has no privacy version (422)', async () => {
    findUser('u-student-approved')!.privacy_version = null;
    findUser('u-student-approved')!.privacy_accepted_at = null;
    server.use(
      http.post(api('/me/terms'), async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        // The page must always send it.
        if (typeof body.privacy_version !== 'string') {
          return HttpResponse.json(
            { error_code: 'VALIDATION_ERROR', message: 'Some details are not valid.' },
            { status: 422 },
          );
        }
        return HttpResponse.json(
          { error_code: 'INTERNAL', message: 'Stop here.' },
          { status: 500 },
        );
      }),
    );
    const { user } = renderApp('/terms', { persona: 'student_approved' });

    await user.click(await screen.findByRole('checkbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    // The 500 (not the 422) proves the page sent privacy_version.
    expect(await screen.findByText(/Stop here\.|went wrong/)).toBeVisible();
  });
});

/*
 * Raters, 22 Dec 2026: the "agree to the new privacy notice" block sat at the end of a 2,464px page
 * of rules the student had already agreed to, and said "before your next booking" while every tab
 * was blocked.
 */
describe('the agreement comes first when only the privacy notice changed', () => {
  it('puts the agreement above the rules, with a link to the notice', async () => {
    publishNotice();
    renderApp('/terms', { persona: 'student_approved' });
    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Please agree to the new privacy notice',
    });
    const rules = screen.getByRole('list', { name: 'The rules' });
    expect(heading.compareDocumentPosition(rules) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: LABEL }).compareDocumentPosition(rules)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByText(/before your next booking/)).not.toBeInTheDocument();
  });

  it('when the rules changed too, says so at the top and links to the agreement at the end', async () => {
    publishNotice();
    publishMockTerms(['Be kind.'], 'Sonia Mehta', new Date('2026-12-22T05:00:00Z'));
    renderApp('/terms', { persona: 'student_approved' });
    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Please agree to the new rules and privacy notice',
    });
    const jump = screen.getByRole('link', { name: 'agree at the end of the page' });
    expect(jump).toHaveAttribute('href', '#accept-terms-title');
    const rules = screen.getByRole('list', { name: 'The rules' });
    expect(jump.compareDocumentPosition(rules) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rules.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a new student still reads the rules first and agrees at the end', async () => {
    renderApp('/terms', { persona: 'student_new' });
    const heading = await screen.findByRole('heading', { level: 2 });
    const rules = screen.getByRole('list', { name: 'The rules' });
    expect(rules.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'agree at the end of the page' })).toBeNull();
  });
});

describe('the way back from /terms and /privacy', () => {
  it('goes back to the profile page a student opened /terms from', async () => {
    const { user, router } = renderApp('/profile', { persona: 'student_approved' });
    await user.click(await screen.findByRole('link', { name: /Terms and conditions/ }));
    await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' });

    await user.click(screen.getByRole('link', { name: 'Back' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'));
  });

  it('offers a "Back to sports booking" button directly to /book when opened from Profile (#386)', async () => {
    const { user, router } = renderApp('/profile', { persona: 'student_approved' });
    await user.click(await screen.findByRole('link', { name: /Terms and conditions/ }));
    await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' });

    const bookingLink = screen.getByRole('link', { name: 'Back to sports booking' });
    expect(bookingLink).toHaveAttribute('href', '/book');
    await user.click(bookingLink);

    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
  });

  it('falls back to the student home page when /terms was opened directly', async () => {
    renderApp('/terms', { persona: 'student_approved' });

    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/book');
  });

  it('takes staff back to the sports office', async () => {
    renderApp('/terms', { persona: 'admin' });

    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin');
    expect(screen.queryByRole('link', { name: 'Back to sports booking' })).not.toBeInTheDocument();
  });

  it('goes back to the waiting page a pending student opened /terms from', async () => {
    renderApp('/terms', { persona: 'student_pending' });

    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/pending');
    expect(screen.queryByRole('link', { name: 'Back to sports booking' })).not.toBeInTheDocument();
  });

  it('shows no Back while the student cannot leave until they agree (it would bounce)', async () => {
    renderApp('/terms', { persona: 'student_new' });

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Agree to the rules to get started' }),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Back' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to sports booking' })).not.toBeInTheDocument();
    // Signing out is still there.
    expect(screen.getByRole('button', { name: /account|menu/i })).toBeVisible();
  });

  it('returns from the privacy notice to /terms', async () => {
    publishNotice();
    const { user, router } = renderApp('/terms', { persona: 'student_approved' });
    await user.click(await screen.findByRole('link', { name: 'Read the privacy notice' }));
    await screen.findByRole('heading', { level: 1, name: 'Privacy notice' });

    await user.click(screen.getByRole('link', { name: 'Back' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Please agree to the new privacy notice',
      }),
    ).toBeVisible();
  });

  it('links the privacy notice opened directly back to the start page', async () => {
    renderApp('/privacy', { persona: 'signed_out' });

    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/');
  });
});
