import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/lib/api/types';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import TermsPage from './TermsPage';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_terms'); // Meher Shah: approved, terms not accepted yet
});

const TERMS =
  'Wear non-marking shoes on every court.\r\n\r\nLeave the court on time\nfor the next group.\n\n\nNo food on court.';

function meWithTerms(text: string | null = TERMS): Me {
  const base = makeMe({
    id: 'u-student-terms',
    full_name: 'Meher Shah',
    must_accept_terms: true,
  });
  return { ...base, settings: { ...base.settings, terms_text: text as string } };
}

function renderPage(me: Me = meWithTerms()) {
  const refresh = vi.fn(async () => {});
  const accepts: Request[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/me/terms/accept')) {
      accepts.push(request);
    }
  });
  const view = renderWithProviders(<TermsPage />, { session: makeSession(me, { refresh }) });
  return { ...view, refresh, accepts, user: userEvent.setup() };
}

const checkbox = () =>
  screen.getByRole('checkbox', { name: 'I have read and agree to the terms and conditions' });
const acceptButton = () => screen.getByRole('button', { name: 'Accept and continue' });

describe('TermsPage', () => {
  it('shows the terms from me.settings.terms_text, one paragraph per blank-line block', () => {
    renderPage();
    const region = screen.getByRole('region', { name: 'Terms and conditions' });
    expect(within(region).getByRole('heading', { name: 'Terms and conditions' })).toBeVisible();
    const paragraphs = within(region)
      .getAllByText(/./, { selector: 'p' })
      .map((p) => p.textContent);
    expect(paragraphs).toEqual([
      'Wear non-marking shoes on every court.',
      'Leave the court on time\nfor the next group.',
      'No food on court.',
    ]);
    expect(screen.getByRole('heading', { name: 'Before you book' })).toBeVisible();
    expect(checkbox()).not.toBeChecked();
  });

  it('says so plainly when the sports office has not written any terms', () => {
    renderPage(meWithTerms('   '));
    expect(screen.getByText("The sports office hasn't added any terms yet.")).toBeVisible();
  });

  it('copes with terms_text missing from GET /me', () => {
    renderPage(meWithTerms(null));
    expect(screen.getByText("The sports office hasn't added any terms yet.")).toBeVisible();
  });

  it('asks to tick the box and sends nothing when "Accept and continue" is clicked without it', async () => {
    const { user, accepts, refresh } = renderPage();
    await user.click(acceptButton());
    expect(screen.getByText('Tick the box to accept the terms.')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(accepts).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
    expect(db.users.find((u) => u.id === 'u-student-terms')?.terms_accepted_at).toBeNull();

    // Ticking the box clears the message.
    await user.click(checkbox());
    expect(screen.queryByText('Tick the box to accept the terms.')).not.toBeInTheDocument();
  });

  it('ticking then accepting calls POST /me/terms/accept (with CSRF) and refreshes the session', async () => {
    const { user, accepts, refresh } = renderPage();
    await user.click(checkbox());
    expect(checkbox()).toBeChecked();
    await user.click(acceptButton());
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(accepts).toHaveLength(1);
    expect(accepts[0].headers.get('X-CSRF-Token')).toBe('mock-csrf-token');
    expect(db.users.find((u) => u.id === 'u-student-terms')?.terms_accepted_at).not.toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a double click sends one request', async () => {
    server.use(
      http.post(api('/me/terms/accept'), async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return undefined;
      }),
    );
    const { user, accepts, refresh } = renderPage();
    await user.click(checkbox());
    await user.dblClick(acceptButton());
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(accepts).toHaveLength(1);
  });

  it('shows a danger banner when the API refuses, and does not refresh', async () => {
    server.use(
      http.post(api('/me/terms/accept'), () =>
        HttpResponse.json(
          { error_code: 'SERVER_ERROR', message: 'Traceback…', request_id: 'r-9' },
          { status: 500 },
        ),
      ),
    );
    const { user, refresh } = renderPage();
    await user.click(checkbox());
    await user.click(acceptButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Something went wrong on our side/);
    expect(alert).not.toHaveTextContent(/Traceback/);
    expect(refresh).not.toHaveBeenCalled();
    // They can try again.
    expect(acceptButton()).toBeEnabled();
  });

  it('shows a danger banner when the network drops', async () => {
    server.use(http.post(api('/me/terms/accept'), () => HttpResponse.error()));
    const { user, refresh } = renderPage();
    await user.click(checkbox());
    await user.click(acceptButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't reach the server. Check your connection and try again.",
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});
