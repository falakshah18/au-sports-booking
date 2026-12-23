import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * The whole app through the real router, guards, layouts and lazy pages, against the MSW mock
 * backend: where each kind of user lands, what each staff role can open, and what happens when
 * the session or the network goes away.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const titleOf = (page: string) => `${page} · Ahmedabad University Sports Booking`;
async function expectPage(
  router: { state: { location: { pathname: string } } },
  path: string,
  title: string,
) {
  await waitFor(() => expect(router.state.location.pathname).toBe(path));
  await waitFor(() => expect(document.title).toBe(titleOf(title)));
}

describe('landing pages per user', () => {
  it.each<[PersonaId, string, string]>([
    ['signed_out', '/login', 'Sign in'],
    // The rules come before the photos (ADR-014): a new student starts on /terms.
    ['student_new', '/terms', 'Terms and conditions'],
    ['student_pending', '/pending', 'Waiting for approval'],
    ['student_rejected', '/rejected', 'Photos not accepted'],
    ['student_expired', '/reverify', 'Access ended'],
    ['student_terms', '/terms', 'Terms and conditions'],
    ['student_approved', '/book', 'Book a court'],
    ['super_admin', '/admin', 'Home'],
    ['admin', '/admin', 'Home'],
  ])('%s opening / lands on %s', async (persona, path, title) => {
    const { router } = renderApp('/', { persona });
    await expectPage(router, path, title);
  });

  it('sends a signed-out visitor of a deep link to sign in, remembering where they were going', async () => {
    const { router } = renderApp('/book?sport=2', { persona: 'signed_out' });
    await expectPage(router, '/login', 'Sign in');
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/book?sport=2')}`);
  });

  it('keeps students out of every staff page (sent to their own home, not a 403 page)', async () => {
    const { router } = renderApp('/admin/staff', { persona: 'student_approved' });
    await expectPage(router, '/book', 'Book a court');
    expect(screen.queryByText("You don't have access to this page")).not.toBeInTheDocument();
  });

  it('lets a waiting student look at /book (read-only, pages.md) and keeps an approved one off the onboarding steps', async () => {
    const pending = renderApp('/book', { persona: 'student_pending' });
    await expectPage(pending.router, '/book', 'Book a court');
    pending.unmount();
    const approved = renderApp('/onboarding/photos', { persona: 'student_approved' });
    await expectPage(approved.router, '/book', 'Book a court');
  });

  it.each(['/profile', '/onboarding/photos', '/pending', '/rejected', '/reverify'])(
    'sends staff away from the student-only page %s to /admin',
    async (path) => {
      const { router } = renderApp(path, { persona: 'admin' });
      await expectPage(router, '/admin', 'Home');
    },
  );

  it('lets staff who can book open Book a court and My bookings (ADR-017)', async () => {
    const book = renderApp('/book', { persona: 'admin' });
    await expectPage(book.router, '/book', 'Book a court');
    // The way back to the staff pages; never the student Profile.
    expect((await screen.findAllByRole('link', { name: 'Sports office' }))[0]).toHaveAttribute(
      'href',
      '/admin',
    );
    expect(screen.queryByRole('link', { name: 'Profile' })).not.toBeInTheDocument();
    book.unmount();
    const mine = renderApp('/my-bookings', { persona: 'admin' });
    await expectPage(mine.router, '/my-bookings', 'My bookings');
  });

  it('sends staff who owe the rules to the gate first, with the page to come back to', async () => {
    const { router } = renderApp('/my-bookings', { persona: 'super_admin' });
    await expectPage(router, '/terms', 'Terms and conditions');
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/my-bookings')}`);
  });

  it('keeps a personal-account Super admin (can_book false) off the booking pages', async () => {
    findUser('u-sonia')!.email = 'sonia.personal@gmail.com';
    for (const path of ['/book', '/my-bookings', '/terms']) {
      const { router, unmount } = renderApp(path, { persona: 'super_admin' });
      await expectPage(router, '/admin', 'Home');
      unmount();
    }
  });

  it('never shows a student a link to the staff pages', async () => {
    renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('link', { name: 'Sports office' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="/admin"]')).toBeNull();
  });

  it.each(['/onboarding', '/onboarding/details'])(
    'sends old links to the removed programme step (%s) to the ID photos, after the rules',
    async (path) => {
      const { router } = renderApp(path, { persona: 'student_new' });
      await expectPage(router, '/terms', 'Terms and conditions');
      // After agreeing, the gate sends them on to the photos (their home).
      expect(router.state.location.search).toBe('');
    },
  );

  it('lets a new student who accepted the rules reach the ID photos', async () => {
    const student = findUser('u-student-new')!;
    student.terms_accepted_at = new Date().toISOString();
    student.terms_version = MOCK_TERMS.version;
    student.privacy_accepted_at = student.terms_accepted_at;
    student.privacy_version = 'built-in';
    const { router } = renderApp('/onboarding', { persona: 'student_new' });
    await expectPage(router, '/onboarding/photos', 'ID card photos');
  });

  it('shows a plain not-found page for an unknown path, with a way home', async () => {
    renderApp('/no/such/page', { persona: 'student_approved' });
    expect(await screen.findByText("We can't find that page")).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
  });

  // Raters (22 Dec 2026): the tab said only "Ahmedabad University Sports Booking" (WCAG 2.4.2),
  // and the heading was the old 18px sans while every other public page uses Playfair.
  it.each<PersonaId>(['signed_out', 'student_approved'])(
    'names the not-found page in the tab and gives it a page heading (%s)',
    async (persona) => {
      renderApp('/this-does-not-exist', { persona });
      const heading = await screen.findByRole('heading', {
        level: 1,
        name: "We can't find that page",
      });
      expect(heading).toHaveClass('font-display');
      await waitFor(() => expect(document.title).toBe(titleOf('Page not found')));
    },
  );
});

describe('terms and conditions (accepted after every ID approval, ADR-014)', () => {
  it.each(['/book', '/my-bookings', '/profile', '/book?sport=2'])(
    'a just-approved student who must accept the terms opening %s lands on /terms',
    async (path) => {
      const { router } = renderApp(path, { persona: 'student_terms' });
      await expectPage(router, '/terms', 'Terms and conditions');
      expect(await screen.findByRole('button', { name: 'Agree and continue' })).toBeVisible();
    },
  );

  it('every other student, and staff who book, can still read /terms', async () => {
    for (const persona of ['student_pending', 'student_approved', 'admin'] as const) {
      const view = renderApp('/terms', { persona });
      await expectPage(view.router, '/terms', 'Terms and conditions');
      view.unmount();
    }
  });

  it('accepting the terms opens booking', async () => {
    const { router, user } = renderApp('/terms', { persona: 'student_terms' });
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'I have read and agree to the terms and conditions and the privacy notice.',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await expectPage(router, '/book', 'Book a court');
  });
});

describe('/login after signing in (open-redirect attempts)', () => {
  it.each([
    ['//evil.example/phish', '/book'],
    ['https://evil.example/', '/book'],
    ['javascript:alert(1)', '/book'],
    ['/my-bookings', '/my-bookings'],
  ])('?next=%s → %s', async (next, landing) => {
    const { router } = renderApp(`/login?next=${encodeURIComponent(next)}`, {
      persona: 'student_approved',
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(landing));
  });
});

/** Staff pages a role may open (permissions.md §4/§6). Others show "no access" and are hidden. */
const STAFF_PAGES: Array<[string, string, Record<'super_admin' | 'admin', boolean>]> = [
  ['/admin/today', 'Today', { super_admin: true, admin: true }],
  ['/admin/verifications', 'ID checks', { super_admin: true, admin: true }],
  ['/admin/blocks', 'Block courts', { super_admin: true, admin: true }],
  // An Admin manages Admins (the API refuses anything touching a Super admin).
  ['/admin/staff', 'Staff & roles', { super_admin: true, admin: true }],
  // Dec 14: the Booking rules page (manage_setup) is the only one an Admin can't open.
  ['/admin/settings', 'Booking rules', { super_admin: true, admin: false }],
  // 18 Dec: only the Super admin adds sports and sets how many courts each has.
  ['/admin/sports', 'Sports & courts', { super_admin: true, admin: false }],
  // Only a Super admin publishes the rules (18 Dec); an Admin typing the URL is refused too.
  ['/admin/rules', 'Rules & regulations', { super_admin: true, admin: false }],
  // 21 Dec: only a Super admin edits and publishes the privacy notice (manage_setup).
  ['/admin/privacy', 'Privacy notice', { super_admin: true, admin: false }],
  ['/admin/history', 'History & export', { super_admin: true, admin: true }],
  ['/admin/audit', 'Activity log', { super_admin: true, admin: true }],
  ['/admin/more', 'More', { super_admin: true, admin: true }],
];

describe('removed staff pages', () => {
  it.each(['/admin/venues', '/admin/programs', '/admin/help'])(
    '%s is gone (plain not-found page)',
    async (path) => {
      renderApp(path, { persona: 'super_admin' });
      expect(await screen.findByText("We can't find that page")).toBeVisible();
    },
  );
});

describe.each(['super_admin', 'admin'] as const)('%s on every staff page', (role) => {
  it.each(STAFF_PAGES)('%s (%s)', async (path, title, allowed) => {
    const { router } = renderApp(path, { persona: role });
    await expectPage(router, path, title);
    const noAccess = "You don't have access to this page";
    if (allowed[role]) {
      // The page itself rendered (its heading; no error boundary, no refusal).
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(screen.queryByText(noAccess)).not.toBeInTheDocument();
      expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    } else {
      expect(await screen.findByText(noAccess)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/admin');
      // …and the page is hidden from the staff navigation (not shown disabled).
      const nav = screen.getByRole('navigation', { name: 'Staff' });
      expect(within(nav).queryByRole('link', { name: new RegExp(`^${title}`) })).toBeNull();
    }
  });
});

describe('the privacy notice editor in the staff navigation (21 Dec 2026)', () => {
  it('is in the sidebar and on the phone More page for a Super admin', async () => {
    const { router } = renderApp('/admin/more', { persona: 'super_admin' });
    await expectPage(router, '/admin/more', 'More');
    // The desktop sidebar is display:none at jsdom's width, so it is looked up with hidden.
    const nav = await screen.findByRole('navigation', { name: 'Staff', hidden: true });
    expect(
      within(nav).getByRole('link', { name: /^Privacy notice/, hidden: true }),
    ).toHaveAttribute('href', '/admin/privacy');
    const more = await screen.findByRole('navigation', { name: 'More pages' });
    expect(within(more).getByRole('link', { name: /^Privacy notice/ })).toHaveAttribute(
      'href',
      '/admin/privacy',
    );
  });

  it('is in neither for an Admin', async () => {
    const { router } = renderApp('/admin/more', { persona: 'admin' });
    await expectPage(router, '/admin/more', 'More');
    // The public notice is still linked for everyone.
    expect(await screen.findByRole('link', { name: 'How we use your data' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    expect(document.querySelector('a[href="/admin/privacy"]')).toBeNull();
  });

  it('a Super admin publishes and the public page shows the new text', async () => {
    const { router, user } = renderApp('/admin/privacy', { persona: 'super_admin' });
    await expectPage(router, '/admin/privacy', 'Privacy notice');
    const editor = await screen.findByRole('textbox', { name: /The notice/ });
    await user.clear(editor);
    await user.type(editor, '## Who we are{enter}Published from the editor.');
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));
    expect(await screen.findByText(/^Published version /)).toBeVisible();

    await router.navigate('/privacy');
    await expectPage(router, '/privacy', 'Privacy notice');
    // Wait for the editor (whose preview shows the same text) to be gone.
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
    expect(await screen.findByText('Published from the editor.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back' })).toBeVisible();
  });
});

describe('session and network failures', () => {
  it('a 401 mid-session clears the session and lands on sign-in with a plain message', async () => {
    const { router, user } = renderApp('/book', { persona: 'student_approved' });
    await expectPage(router, '/book', 'Book a court');
    expect(await screen.findByRole('button', { name: /^Table tennis/ })).toBeInTheDocument();

    // The session cookie expires on the server.
    setPersonaId('signed_out');
    await user.click(screen.getByRole('button', { name: /^Table tennis/ }));

    await expectPage(router, '/login', 'Sign in');
    expect(await screen.findByText('Your session has ended. Please sign in again.')).toBeVisible();
  });

  it('shows a plain retryable error when GET /me fails with a 500, and recovers on retry', async () => {
    let fail = true;
    server.use(
      http.get(api('/me'), () =>
        fail
          ? HttpResponse.json(
              {
                error_code: 'SERVER_ERROR',
                message: 'Traceback (most recent call last)…',
                request_id: 'r1',
              },
              { status: 500 },
            )
          : undefined,
      ),
    );
    const { router, user } = renderApp('/book', { persona: 'student_approved' });
    // The plain sentence plus the request id to quote, never the server's own text.
    expect(
      await screen.findByText(/^Something went wrong on our side\. Please try again\./),
    ).toHaveTextContent('Reference: r1');
    expect(screen.queryByText(/Traceback/)).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await expectPage(router, '/book', 'Book a court');
  });

  it('says the server could not be reached when the network is down', async () => {
    server.use(http.get(api('/me'), () => HttpResponse.error()));
    renderApp('/book', { persona: 'student_approved' });
    expect(
      await screen.findByText("We couldn't reach the server. Check your connection and try again."),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('signing out clears the session and returns to /login', async () => {
    const { router, user } = renderApp('/admin/more', { persona: 'admin' });
    const main = await screen.findByRole('main');
    await user.click(await within(main).findByRole('button', { name: 'Sign out' }));
    await expectPage(router, '/login', 'Sign in');
    // Going back to a staff page now asks for sign-in again.
    await router.navigate('/admin/today');
    await expectPage(router, '/login', 'Sign in');
  });
});
