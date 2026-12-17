import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const ALUMNI_RULE =
  'Alumni, past students and past faculty are not allowed to play; outside members and family are not allowed to play.';

describe('Terms and conditions page (/terms, #150)', () => {
  it('shows the versioned rules with a link to the privacy notice', async () => {
    renderApp('/terms', { persona: 'student_new' });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(`Version ${MOCK_TERMS.version}`)).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'The rules' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(MOCK_TERMS.rules);
    expect(within(list).getByText(ALUMNI_RULE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'privacy notice' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });

  it('is open to students at every stage', async () => {
    for (const persona of ['student_pending', 'student_rejected', 'student_expired'] as const) {
      const view = renderApp('/terms', { persona });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
      ).toBeInTheDocument();
      // Only an approved student who owes the terms is asked to agree.
      expect(screen.queryByRole('button', { name: 'Agree and continue' })).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('renders the rules as text, never as HTML', async () => {
    server.use(
      http.get(api('/terms'), () =>
        HttpResponse.json({ version: '2027-01-01', rules: ['<img src=x onerror=alert(1)>'] }),
      ),
    );
    renderApp('/terms', { persona: 'student_new' });

    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('says the terms could not load and offers a retry', async () => {
    server.use(http.get(api('/terms'), () => HttpResponse.error()));
    renderApp('/terms', { persona: 'student_new' });

    expect(await screen.findByText("The terms and conditions didn't load.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('sends staff to their own home (they never accept the terms)', async () => {
    const { router } = renderApp('/terms', { persona: 'super_admin' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('a new student is not asked to agree before sending photos (the terms come after approval)', async () => {
    const { router } = renderApp('/onboarding/photos', { persona: 'student_new' });

    expect(await screen.findByRole('button', { name: /Send/ })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/onboarding/photos');
    expect(
      screen.queryByRole('checkbox', { name: /I have read and agree/ }),
    ).not.toBeInTheDocument();
  });

  it('a student waiting for the ID check can read the rules but is not asked to agree', async () => {
    renderApp('/terms', { persona: 'student_pending' });

    expect(await screen.findByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: /I have read and agree/ }),
    ).not.toBeInTheDocument();
  });
});

describe('the rules gate after an approval (ADR-013)', () => {
  it('sends a just-approved student to /terms, asks them to agree to book, then lets them in', async () => {
    const { user, router } = renderApp('/book', { persona: 'student_terms' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByRole('heading', { level: 2, name: /Your ID is approved/ }),
    ).toBeInTheDocument();
    const agree = await screen.findByRole('button', { name: 'Agree and continue' });
    expect(agree).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(agree);

    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(findUser('u-student-terms')!.terms_version).toBe(MOCK_TERMS.version);
  });

  it('has no Back arrow on the gate (every other page sends the student back here), but keeps the account menu (Sign out)', async () => {
    const { user } = renderApp('/terms', { persona: 'student_terms' });

    await screen.findByRole('button', { name: 'Agree and continue' });
    expect(screen.queryByRole('link', { name: 'Back' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});

describe('the agree button (double tap)', () => {
  it('a double tap on "Agree and continue" records one acceptance, not two audit rows', async () => {
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms')) posts++;
    });
    const { user, router } = renderApp('/terms', { persona: 'student_terms' });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    const agree = screen.getByRole('button', { name: 'Agree and continue' });
    fireEvent.click(agree);
    fireEvent.click(agree);

    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    server.events.removeAllListeners();
    expect(posts).toBe(1);
  });

  it('can agree again after a refusal (the guard is released on error)', async () => {
    let calls = 0;
    server.use(
      http.post(api('/me/terms'), () => {
        calls++;
        if (calls > 1) return undefined; // falls through to the mock API
        return HttpResponse.json(
          {
            error: {
              code: 'SERVER_ERROR',
              message: 'Something went wrong on our side. Please try again.',
            },
          },
          { status: 500 },
        );
      }),
    );
    const { user, router } = renderApp('/terms', { persona: 'student_terms' });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(calls).toBe(2);
  });
});
