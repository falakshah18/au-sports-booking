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
    expect(within(list).getByText('Wear sportswear when you play.')).toBeInTheDocument();
    expect(
      within(list).getByText('You are responsible for your own equipment.'),
    ).toBeInTheDocument();
    expect(within(list).queryByText(/alumni/i)).toBeNull();
    expect(screen.getByRole('link', { name: 'privacy notice' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });

  it('is open to students at every stage, with a way back to the photos step', async () => {
    for (const persona of ['student_pending', 'student_rejected', 'student_expired'] as const) {
      const view = renderApp('/terms', { persona });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute(
        'href',
        '/onboarding/photos',
      );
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

  it('first sign-in: a new student must agree before Your details, then is not asked again', async () => {
    const { user, router } = renderApp('/onboarding/details', { persona: 'student_new' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByText(
        'Read the rules above and agree before you send your details and ID card.',
      ),
    ).toBeInTheDocument();
    const agree = await screen.findByRole('button', { name: 'Agree and continue' });
    expect(agree).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(agree);

    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/details'));
    await router.navigate('/onboarding/details');
    expect(router.state.location.pathname).toBe('/onboarding/details');
  });
});

describe('the first-sign-in rules gate (#86, S-14)', () => {
  it('has no dead Back arrow (it led to the photos step, which sends them straight back here), but keeps Sign out', async () => {
    renderApp('/terms', { persona: 'student_new' });

    await screen.findByRole('button', { name: 'Agree and continue' });
    expect(screen.queryByRole('link', { name: 'Back' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('names it as a first step, not as "keep booking" (a new student has never booked)', async () => {
    renderApp('/onboarding/details', { persona: 'student_new' });

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Agree to the rules to get started' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Please agree to keep booking')).not.toBeInTheDocument();
  });

  it('an expired student whose photos were deleted is not trapped on /terms (the API asks every renewal on the photos step)', async () => {
    // Staff deleted the ID photos of an EXPIRED student (#44): status stays EXPIRED, onboarding is
    // incomplete again, and `terms.must_accept` stays true even after `POST /me/terms`.
    const expired = findUser('u-student-expired')!;
    expired.onboarding_complete = false;
    const { router } = renderApp('/onboarding/details', { persona: 'student_expired' });

    expect(
      await screen.findByLabelText('Your programme', undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/onboarding/details');
  });
});

describe('the agree button (double tap)', () => {
  it('a double tap on "Agree and continue" records one acceptance, not two audit rows', async () => {
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms')) posts++;
    });
    const { user, router } = renderApp('/terms', { persona: 'student_new' });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    const agree = screen.getByRole('button', { name: 'Agree and continue' });
    fireEvent.click(agree);
    fireEvent.click(agree);

    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/details'));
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
    const { user, router } = renderApp('/terms', { persona: 'student_new' });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/details'));
    expect(calls).toBe(2);
  });
});
