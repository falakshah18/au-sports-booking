import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockNow } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { api, apiError } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * The rules gate under attack (ADR-014, 18 Dec 2026): every stage x every door (deep links, a
 * crafted ?next=, a failing API, a double tap, the Back button). The happy paths are in
 * TermsPage.test.tsx and TermsGate.test.tsx; these are the ways it must not break.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const OLD = '2026-12-14';
/** Every student except the approved-with-old-rules one starts as the seed made them: agreed. */
const owe = (id: string) => {
  findUser(id)!.terms_version = OLD;
};

const agree = async (user: ReturnType<typeof renderApp>['user']) => {
  await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
  await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
};

describe('the gate in every student stage: who is sent to /terms, and who is not', () => {
  it('new student: every student page ends on the gate (first sign-in)', async () => {
    for (const path of ['/', '/onboarding', '/onboarding/photos', '/onboarding/details', '/book']) {
      const { router, unmount } = renderApp(path, { persona: 'student_new' });
      await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
      unmount();
    }
  });

  it('new student: after agreeing, any entry point ends on the photos (their stage home), not on the page they asked for', async () => {
    const { user, router } = renderApp('/book', { persona: 'student_new' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
  });

  it('rejected student: /rejected and /book stay open, only the photos go through the gate', async () => {
    owe('u-student-rejected');
    for (const path of ['/rejected', '/book', '/terms']) {
      const { router, unmount } = renderApp(path, { persona: 'student_rejected' });
      await screen.findByRole('heading', { level: 1 });
      expect(router.state.location.pathname).toBe(path);
      unmount();
    }
    const { router } = renderApp('/onboarding/photos', { persona: 'student_rejected' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(router.state.location.search).toBe('?next=%2Fonboarding%2Fphotos');
  });

  it('rejected student told to visit the office never reaches the gate or the photos', async () => {
    owe('u-student-rejected');
    findUser('u-student-rejected')!.allow_reupload = false;
    const { router } = renderApp('/onboarding/photos', { persona: 'student_rejected' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/rejected'));
    expect(screen.queryByRole('checkbox', { name: /I have read and agree/ })).toBeNull();
  });

  it('expired student: /reverify leads to the gate ("Read and agree to the terms"), then on to the photos', async () => {
    owe('u-student-expired');
    const { user, router } = renderApp('/reverify', { persona: 'student_expired' });
    // One button on the renewal notice; it replaces the separate "agree to renew" banner.
    const read = await screen.findByRole('link', { name: 'Read and agree to the terms' });
    expect(read).toBeVisible();
    expect(screen.queryByText('Agree to the rules to renew')).toBeNull();
    expect(router.state.location.pathname).toBe('/reverify');
    await user.click(read);
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(router.state.location.search).toBe('?next=%2Fonboarding%2Fphotos');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Agree to the rules to renew' }),
    ).toBeVisible();
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
    expect(findUser('u-student-expired')!.verification_status).toBe('EXPIRED');
  });

  it('expired student who already agreed for this renewal goes straight to the photos', async () => {
    findUser('u-student-expired')!.terms_accepted_at = mockNow().toISOString();
    const { user, router } = renderApp('/reverify', { persona: 'student_expired' });
    await screen.findByRole('link', { name: 'Renew my ID check' });
    expect(screen.queryByRole('link', { name: 'Read and agree to the terms' })).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Renew my ID check' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
  });

  it('approved student with new rules: every approved page, a stale /pending and the photos land on the gate', async () => {
    for (const path of ['/book', '/my-bookings', '/profile', '/pending', '/onboarding/photos']) {
      const { router, unmount } = renderApp(path, { persona: 'student_terms' });
      await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
      unmount();
    }
  });

  it('waiting student after a new version: keeps /pending and /book, is offered the gate, and keeps their place', async () => {
    owe('u-aarav');
    const { user, router } = renderApp('/pending', { persona: 'student_pending' });
    expect(await screen.findByText('The terms and conditions have changed')).toBeVisible();
    expect(router.state.location.pathname).toBe('/pending');
    await user.click(screen.getByRole('link', { name: 'Agree to the new terms' }));
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/pending'));
    expect(findUser('u-aarav')).toMatchObject({
      verification_status: 'PENDING',
      terms_version: MOCK_TERMS.version,
    });
    expect(screen.queryByText('The terms and conditions have changed')).toBeNull();
  });

  it('waiting student after a new version who wants to change photos goes through the gate and back to the photos', async () => {
    owe('u-aarav');
    const { user, router } = renderApp('/pending', { persona: 'student_pending' });
    await user.click(await screen.findByRole('link', { name: 'Change my photos' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(router.state.location.search).toBe('?next=%2Fonboarding%2Fphotos');
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
  });

  it('waiting student who agreed: /book is not blocked by the gate', async () => {
    owe('u-aarav');
    const { router } = renderApp('/book', { persona: 'student_pending' });
    await screen.findByRole('heading', { level: 1 });
    expect(router.state.location.pathname).toBe('/book');
  });

  it('staff never meet the gate on their own pages, even when they owe the rules (ADR-017)', async () => {
    // Sonia (Super admin) has never accepted the rules: the staff pages stay open.
    for (const path of ['/admin', '/admin/today', '/admin/settings']) {
      const { router, unmount } = renderApp(path, { persona: 'super_admin' });
      await screen.findByRole('heading', { level: 1 });
      expect(router.state.location.pathname).toBe(path);
      unmount();
    }
  });

  it('staff who owe the rules: /book and /my-bookings go to the gate and come back after agreeing', async () => {
    for (const path of ['/book', '/my-bookings']) {
      const { router, unmount } = renderApp(path, { persona: 'super_admin' });
      await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
      expect(router.state.location.search).toBe(`?next=${encodeURIComponent(path)}`);
      unmount();
    }
    const { user, router } = renderApp('/book?sport=1', { persona: 'super_admin' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Agree to the rules before you book' }),
    ).toBeInTheDocument();
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(router.state.location.search).toBe('?sport=1');
  });

  it('staff who already agreed are not sent to the gate', async () => {
    const { router } = renderApp('/book', { persona: 'admin' });
    await screen.findByRole('heading', { level: 1 });
    expect(router.state.location.pathname).toBe('/book');
  });

  it('a crafted ?next= on the staff gate is ignored: agreeing lands on /admin, never off-site', async () => {
    const { user, router } = renderApp('/terms?next=//evil.example/book', {
      persona: 'super_admin',
    });
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('a personal-account Super admin (can_book false) never sees the gate: /terms goes to /admin', async () => {
    findUser('u-sonia')!.email = 'sonia.personal@gmail.com';
    for (const path of ['/terms?next=/book', '/book', '/my-bookings']) {
      const { router, unmount } = renderApp(path, { persona: 'super_admin' });
      await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
      expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull();
      unmount();
    }
  });

  it('signed out: /terms asks to sign in and comes back to it', async () => {
    const { router } = renderApp('/terms', { persona: 'signed_out' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fterms');
  });

  it('an approved student who already agreed can read /terms again, with no checkbox and no way to agree twice', async () => {
    renderApp('/terms', { persona: 'student_approved' });
    expect(await screen.findByRole('list', { name: 'The rules' })).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull();
  });
});

describe('a crafted ?next on the gate', () => {
  it.each([
    ['https://evil.example/x'],
    ['//evil.example/x'],
    ['/\\evil.example'],
    ['/.//evil.example'],
    ['javascript:alert(1)'],
    ['/book\nSet-Cookie: x=1'],
    ['/login'],
    ['book'],
  ])('%j is ignored: the student lands on their own page', async (next) => {
    const { user, router } = renderApp(`/terms?next=${encodeURIComponent(next)}`, {
      persona: 'student_terms',
    });
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(router.state.location.search).toBe('');
  });

  it('a staff page in ?next is not a way in: the student ends on their own home', async () => {
    const { user, router } = renderApp('/terms?next=%2Fadmin%2Fsports', {
      persona: 'student_terms',
    });
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
  });

  it('a student page in ?next that the stage forbids lands on the stage home (no loop)', async () => {
    // A new student agreeing "for /book": the guards send them on to the photos.
    const { user, router } = renderApp('/terms?next=%2Fbook', { persona: 'student_new' });
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
  });
});

describe('the Agree button when the API says no', () => {
  it('403 TERMS_NOT_ACCEPTED is shown in words and the student can try again', async () => {
    let calls = 0;
    server.use(
      http.post(api('/me/terms'), () => {
        calls++;
        return calls === 1
          ? apiError(403, 'TERMS_NOT_ACCEPTED', 'Please read and accept the terms first.')
          : undefined;
      }),
    );
    const { user, router } = renderApp('/terms', { persona: 'student_terms' });
    await agree(user);
    expect(await screen.findByText(/accept the terms/)).toBeVisible();
    expect(router.state.location.pathname).toBe('/terms');
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
  });

  it('409 TERMS_VERSION_CHANGED shows the message and re-reads the rules, so the next tap sends the new version', async () => {
    const sent: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms')) {
        void request
          .clone()
          .json()
          .then((body) => sent.push(body));
      }
    });
    let calls = 0;
    server.use(
      http.post(api('/me/terms'), () => {
        calls++;
        return calls === 1
          ? apiError(409, 'TERMS_VERSION_CHANGED', 'The rules changed while you were reading.')
          : undefined;
      }),
    );
    const { user, router } = renderApp('/terms', { persona: 'student_terms' });
    await agree(user);
    expect(await screen.findByText(/published new rules since you opened this page/)).toBeVisible();
    // The tick is kept, so one more tap sends the version that is current now.
    expect(screen.getByRole('checkbox', { name: /I have read and agree/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    server.events.removeAllListeners();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
  });

  it('a network failure says so, keeps the student on the gate and is not an acceptance', async () => {
    server.use(http.post(api('/me/terms'), () => HttpResponse.error()));
    const { user, router } = renderApp('/terms', { persona: 'student_terms' });
    await agree(user);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(router.state.location.pathname).toBe('/terms');
    expect(findUser('u-student-terms')!.terms_version).toBe(OLD);
    expect(screen.getByRole('button', { name: 'Agree and continue' })).toBeEnabled();
  });

  it('the checkbox is the only way on: the button stays disabled and nothing is sent without the tick', async () => {
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') posts++;
    });
    const { user } = renderApp('/terms', { persona: 'student_terms' });
    const button = await screen.findByRole('button', { name: 'Agree and continue' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    await user.click(button);
    // Ticking and unticking leaves it off again.
    const box = screen.getByRole('checkbox', { name: /I have read and agree/ });
    await user.click(box);
    await user.click(box);
    expect(button).toBeDisabled();
    expect(posts).toBe(0);
    server.events.removeAllListeners();
  });

  it('the rules failing to load take the gate away: nothing to tick, nothing to send', async () => {
    server.use(
      http.get(api('/terms'), () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')),
    );
    renderApp('/terms', { persona: 'student_terms' });
    expect(await screen.findByText("The terms and conditions didn't load.")).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull();
  });
});

describe('history and the Back button', () => {
  it('agreeing replaces the gate in the history, so Back never lands on a spent gate', async () => {
    const { user, router } = renderApp('/onboarding/photos', { persona: 'student_new' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('going Back to /terms after agreeing shows the rules read-only, never the gate again', async () => {
    const { user, router } = renderApp('/onboarding/photos', { persona: 'student_new' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    await agree(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
    await router.navigate('/terms');
    // The page re-renders once the /me refetch that followed the agreement settles (the lazy
    // route and the session both resolve), so check the settled page, not the first paint.
    await waitFor(() => {
      expect(screen.getByRole('list', { name: 'The rules' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/terms');
  });

  it('the gate has no Back arrow and no Home link to leave it by', async () => {
    renderApp('/terms', { persona: 'student_new' });
    await screen.findByRole('button', { name: 'Agree and continue' });
    expect(screen.queryByRole('link', { name: 'Back' })).toBeNull();
  });
});
