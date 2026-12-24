import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LATCH_MS } from '@/components/ui/Button';
import { queryKeys } from '@/lib/api/queryKeys';
import { createQueryClient } from '@/lib/queryClient';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS, publishMockTerms } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { createTestQueryClient } from '@/test/utils';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe('Terms and conditions page (/terms, #150)', () => {
  it('shows the rules as numbered clauses, the date they were last updated and a link to the privacy notice', async () => {
    renderApp('/terms', { persona: 'student_new' });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
    ).toBeInTheDocument();
    // 21 Dec 2026: the date replaces "Version 2026-12-21".
    expect(await screen.findByText('Last updated 21 December 2026')).toBeInTheDocument();
    expect(screen.queryByText(/^Version /)).not.toBeInTheDocument();
    expect(screen.getByText('Ahmedabad University · Sports')).toBeInTheDocument();
    expect(
      screen.getByText(
        'To book and use the sports facilities on campus, you agree to the following:',
      ),
    ).toBeInTheDocument();

    // Numbered clauses in an <ol>, as in a university policy, not a checkmark list.
    const list = await screen.findByRole('list', { name: 'The rules' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.lastElementChild?.textContent)).toEqual(MOCK_TERMS.rules);
    items.forEach((item, index) => {
      const number = item.firstElementChild!;
      expect(number).toHaveTextContent(`${index + 1}.`);
      // The <ol> already numbers them for screen readers.
      expect(number).toHaveAttribute('aria-hidden', 'true');
    });
    expect(list.querySelector('svg')).toBeNull();
    expect(
      within(list).getByText(
        'Arrive on time. If you cannot come, cancel in the app so that others can use the court.',
      ),
    ).toBeInTheDocument();
    expect(
      within(list).getByText(
        'If you break these rules, the University may suspend your access to the sports facilities.',
      ),
    ).toBeInTheDocument();
    expect(within(list).queryByText(/alumni/i)).toBeNull();
    expect(screen.getByRole('link', { name: 'privacy notice' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    // The University is never "AU" on the page.
    expect(screen.getByRole('main').textContent).not.toMatch(/\bAU\b/);
  });

  it.each([
    ['a second version that day', '2026-12-21.2', 'Last updated 21 December 2026'],
    ['another date', '2027-01-05', 'Last updated 5 January 2027'],
    ['a version that is not a date', 'draft-7', 'Last updated draft-7'],
  ])('shows %s as "%s"', async (_label, version, shown) => {
    server.use(http.get(api('/terms'), () => HttpResponse.json({ version, rules: ['Be kind.'] })));
    renderApp('/terms', { persona: 'student_approved' });
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it('is open to students at every stage', async () => {
    for (const persona of ['student_pending', 'student_rejected', 'student_expired'] as const) {
      const view = renderApp('/terms', { persona });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
      ).toBeInTheDocument();
      view.unmount();
    }
  });

  it('asks a rejected or expired student to agree again before their new photos (every upload)', async () => {
    for (const [persona, title] of [
      ['student_rejected', /Agree to the rules before you send new photos/],
      ['student_expired', /Agree to the rules to renew/],
    ] as const) {
      const view = renderApp('/terms', { persona });
      expect(await screen.findByRole('heading', { level: 2, name: title })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agree and continue' })).toBeInTheDocument();
      view.unmount();
    }
  });

  it('renders the rules as text, never as HTML', async () => {
    server.use(
      http.get(api('/terms'), () =>
        HttpResponse.json({
          version: '2027-01-01',
          rules: ['<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">tap</a>'],
        }),
      ),
    );
    renderApp('/terms', { persona: 'student_new' });

    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(screen.getByText('<a href="javascript:alert(1)">tap</a>')).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText('Last updated 1 January 2027')).toBeInTheDocument();
  });

  it('keeps two identical rules as two numbered clauses', async () => {
    server.use(
      http.get(api('/terms'), () =>
        HttpResponse.json({ version: '2027-01-01', rules: ['Same rule.', 'Same rule.'] }),
      ),
    );
    renderApp('/terms', { persona: 'student_approved' });
    const list = await screen.findByRole('list', { name: 'The rules' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['1.Same rule.', '2.Same rule.']);
  });

  it('says the terms could not load and offers a retry', async () => {
    server.use(http.get(api('/terms'), () => HttpResponse.error()));
    renderApp('/terms', { persona: 'student_new' });

    expect(await screen.findByText("The terms and conditions didn't load.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('lets staff who book read and accept the rules, with a way back to the sports office (ADR-017)', async () => {
    const { user, router } = renderApp('/terms?next=/my-bookings', { persona: 'super_admin' });
    expect(await screen.findByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Everyone who plays on the University's courts agrees to the same rules, staff too. Read them above and agree, then book your court.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin');
    await user.click(screen.getByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/my-bookings'));
    expect(findUser('u-sonia')!.terms_version).toBe(MOCK_TERMS.version);
  });

  it('staff who agreed to older rules are asked again with the "rules have changed" copy', async () => {
    findUser('u-ravi')!.terms_version = '2026-12-14';
    renderApp('/terms', { persona: 'admin' });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Please agree to the new rules' }),
    ).toBeInTheDocument();
  });

  it('students never get a way to the sports office', async () => {
    renderApp('/terms', { persona: 'student_pending' });
    expect(await screen.findByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/pending');
    expect(document.querySelector('a[href="/admin"]')).toBeNull();
  });

  it('a student waiting for the ID check who accepted this version is not asked again', async () => {
    renderApp('/terms', { persona: 'student_pending' });

    expect(await screen.findByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: /I have read and agree/ }),
    ).not.toBeInTheDocument();
  });

  it('a waiting student who accepted an older version agrees and goes back to the waiting page', async () => {
    findUser('u-aarav')!.terms_version = '2026-12-14';
    const { user, router } = renderApp('/terms', { persona: 'student_pending' });

    expect(
      await screen.findByRole('heading', { level: 2, name: /Agree to the new rules/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/pending'));
    expect(findUser('u-aarav')).toMatchObject({
      verification_status: 'PENDING',
      terms_version: MOCK_TERMS.version,
    });
  });
});

describe('the rules gate before the ID photos (ADR-014, 18 Dec 2026)', () => {
  it('sends a new student to /terms before the photos, then on to the photos after agreeing', async () => {
    const { user, router } = renderApp('/onboarding/photos', { persona: 'student_new' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByRole('heading', { level: 2, name: /Agree to the rules to get started/ }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
    expect(await screen.findByRole('button', { name: /Send/ })).toBeInTheDocument();
    expect(findUser('u-student-new')!.terms_version).toBe(MOCK_TERMS.version);
    // Agreeing is not an upload: nothing else about the student changes.
    expect(findUser('u-student-new')!.onboarding_complete).toBe(false);
  });

  it('sends a rejected student to /terms before new photos, then back to the photos', async () => {
    const { user, router } = renderApp('/onboarding/photos', { persona: 'student_rejected' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding/photos'));
    expect(findUser('u-student-rejected')!.verification_status).toBe('REVOKED');
  });

  it('sends an approved student to /terms when new rules are published, then back to booking', async () => {
    const { user, router } = renderApp('/book', { persona: 'student_terms' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/terms'));
    expect(
      await screen.findByRole('heading', { level: 2, name: /Please agree to the new rules/ }),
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
    expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('ignores a ?next that leaves the app (open-redirect guard) and lands on the student home', async () => {
    const { user, router } = renderApp('/terms?next=https://evil.example/x', {
      persona: 'student_terms',
    });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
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

    // Past Button's double-tap latch (LATCH_MS), as a person reading the message would be.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));
    expect(calls).toBe(2);
  });
});

/*
 * Super admin raters, 22 Dec 2026: a rule with one very long word (a pasted link) made the whole
 * page scroll sideways, because the clause column was `1fr` (it cannot shrink below its longest
 * word). The column is minmax(0, 1fr) and the words wrap anywhere.
 */
describe('a rule with a very long word', () => {
  it('wraps inside its column instead of widening the page', async () => {
    const long = `See https://sports.ahduni.edu.in/${'a'.repeat(180)} for the full handbook.`;
    publishMockTerms([long, 'Be kind.'], 'Sonia Mehta', new Date('2026-12-22T05:00:00Z'));
    renderApp('/terms', { persona: 'student_approved' });
    const rules = await screen.findByRole('list', { name: 'The rules' });
    const item = within(rules).getByText(long).closest('li')!;
    expect(item).toHaveClass('grid-cols-[2rem_minmax(0,1fr)]');
    expect(item).not.toHaveClass('grid-cols-[2rem_1fr]');
    expect(within(rules).getByText(long)).toHaveClass('min-w-0', 'wrap-anywhere');
  });
});

/*
 * Review of #354, round 3 (student-r2-10): with the app's `networkMode: 'always'` a refresh that
 * fails (offline, on focus: `staleTime` 0) swapped the rules and the agree form for an error, and
 * the tick was gone when they came back. And Try again went away under keyboard focus.
 */
describe('Terms and conditions page — refreshes that fail', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('a refresh that fails offline keeps the rules and the tick, and they are still there back online', async () => {
    const { user, queryClient } = renderApp('/terms', {
      persona: 'student_new',
      queryClient: createQueryClient(),
    });
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    server.use(http.get(api('/terms'), () => HttpResponse.error()));
    act(() => onlineManager.setOnline(false));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.terms }));
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.terms)?.status).toBe('error'));
    expect(screen.queryByText("The terms and conditions didn't load.")).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /I have read and agree/ })).toBeChecked();

    server.resetHandlers();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.terms)?.status).toBe('success'));
    expect(screen.getByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /I have read and agree/ })).toBeChecked();
  });

  it('rules that never loaded: Try again that works puts focus on the page heading, not <body>', async () => {
    let fail = true;
    server.use(http.get(api('/terms'), () => (fail ? HttpResponse.error() : undefined)));
    const { user } = renderApp('/terms', { persona: 'student_new' });
    expect(await screen.findByText("The terms and conditions didn't load.")).toBeInTheDocument();
    fail = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('list', { name: 'The rules' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Terms and conditions' })).toHaveFocus();
  });

  it('rules that never loaded: Try again that fails says so and keeps focus on Try again', async () => {
    server.use(http.get(api('/terms'), () => HttpResponse.error()));
    const { user } = renderApp('/terms', { persona: 'student_new' });
    expect(await screen.findByText("The terms and conditions didn't load.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText("The terms and conditions still didn't load."),
    ).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
  });

  it('opened while rules that failed earlier load again: the skeleton, not the notice (round 5)', async () => {
    const queryClient = createTestQueryClient();
    await queryClient.prefetchQuery({
      queryKey: queryKeys.terms,
      queryFn: () => Promise.reject(new Error('offline')),
    });
    expect(queryClient.getQueryState(queryKeys.terms)?.status).toBe('error');
    server.use(
      http.get(api('/terms'), async () => {
        await delay(200);
        return undefined;
      }),
    );
    renderApp('/terms', { persona: 'student_new', queryClient });
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText("The terms and conditions didn't load.")).not.toBeInTheDocument();
    expect(await screen.findByText(/To book and use the sports facilities/)).toBeInTheDocument();
    expect(screen.queryByText("The terms and conditions didn't load.")).not.toBeInTheDocument();
  });

  it('rules that never loaded: a refetch on its own keeps the notice, not a skeleton', async () => {
    server.use(
      http.get(api('/terms'), async () => {
        await delay(150);
        return HttpResponse.error();
      }),
    );
    const { queryClient } = renderApp('/terms', { persona: 'student_new' });
    expect(await screen.findByText("The terms and conditions didn't load.")).toBeInTheDocument();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    const refetch = act(() => queryClient.refetchQueries({ queryKey: queryKeys.terms }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(screen.getByText("The terms and conditions didn't load.")).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
    await refetch;
    expect(tryAgain).toHaveFocus();
  });
});
