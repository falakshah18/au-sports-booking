import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import ProfilePage from './ProfilePage';

/*
 * F-10 (cross-browser QA, 25 Dec 2026): when GET /me/quota/today failed, Profile's "How booking
 * works" silently left out "Up to N bookings a day", so the student could not tell the limit was
 * missing. It now says it couldn't load it, with a Try again, in that line's place. Against the
 * MSW mock backend ("Student – approved": 1 booking a day for each sport).
 */
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 5_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

const FAILED = "Couldn't load your daily booking limit.";
const STILL = "Still couldn't load your daily booking limit.";

let quotaCalls = 0;
function quotaAnswers(answer: () => Response, wait = 0) {
  quotaCalls = 0;
  server.use(
    http.get(api('/me/quota/today'), async () => {
      quotaCalls += 1;
      if (wait) await delay(wait);
      return answer();
    }),
  );
}

function renderProfile() {
  renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
    initialPath: '/profile',
    session: makeSession(makeMe()),
  });
  return within(screen.getByRole('region', { name: 'How booking works' }));
}

const ruleTexts = (rules: ReturnType<typeof renderProfile>) =>
  rules.getAllByRole('listitem').map((item) => item.textContent);

describe('Profile when the daily limit does not load (F-10)', () => {
  it("says so in the limit line's place, with Try again; the other rules stay", async () => {
    quotaAnswers(() => apiError(500, 'SERVER_ERROR', 'Boom'));
    const rules = renderProfile();

    expect(await rules.findByText(FAILED)).toBeVisible();
    expect(rules.getByRole('button', { name: 'Try again' })).toBeVisible();
    // In the limit's place: first in the list, and nothing pretends to be the limit.
    expect(ruleTexts(rules)[0]).toMatch(/^Couldn't load your daily booking limit\./);
    expect(rules.queryByText(/^Up to \d+ bookings? a day/)).not.toBeInTheDocument();
    expect(rules.getByText(/^Each booking is \d+ minutes/)).toBeInTheDocument();
    expect(rules.getByText(/^Open /)).toBeInTheDocument();
  });

  it('Try again that works shows the limit and moves focus to it, never to <body>', async () => {
    const user = userEvent.setup();
    quotaAnswers(() => apiError(500, 'SERVER_ERROR', 'Boom'));
    const rules = renderProfile();
    await rules.findByText(FAILED);

    server.resetHandlers(); // the server answers again
    await user.click(rules.getByRole('button', { name: 'Try again' }));

    const limit = await rules.findByText('Up to 1 booking a day for each sport');
    expect(rules.queryByText(FAILED)).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(limit.closest('li')).toBe(document.activeElement);
  });

  it('Try again that fails says "still"; a double tap while it runs sends one request', async () => {
    const user = userEvent.setup();
    quotaAnswers(() => apiError(500, 'SERVER_ERROR', 'Boom'), 300);
    const rules = renderProfile();
    await rules.findByText(FAILED);
    const before = quotaCalls;

    await user.dblClick(rules.getByRole('button', { name: 'Try again' }));

    expect(await rules.findByText(STILL)).toBeVisible();
    expect(quotaCalls - before).toBe(1);
  });

  it('offline: the same line (with the offline reason under Try again)', async () => {
    quotaAnswers(() => HttpResponse.error());
    const rules = renderProfile();
    expect(await rules.findByText(FAILED)).toBeVisible();
  });

  it('while it loads, no failure line; when it loads, no failure line', async () => {
    const rules = renderProfile();
    expect(rules.queryByText(FAILED)).not.toBeInTheDocument();
    expect(await rules.findByText('Up to 1 booking a day for each sport')).toBeVisible();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(rules.queryByText(FAILED)).not.toBeInTheDocument();
  });

  it('only the sports failing (booking lengths) is not a missing limit', async () => {
    server.use(http.get(api('/sports'), () => apiError(500, 'SERVER_ERROR', 'Boom')));
    const rules = renderProfile();
    expect(await rules.findByText('Up to 1 booking a day for each sport')).toBeVisible();
    expect(rules.queryByText(FAILED)).not.toBeInTheDocument();
  });
});
