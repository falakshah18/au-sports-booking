import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * ID checks, review of #354 round 4 (staff-r3-1): on a phone, when the first load failed, "Try
 * again" (and every poll of the waiting queue) swapped the notice for the full-page skeleton, so
 * the button vanished under the thumb and a second failure said nothing new.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

const NOTICE = "We couldn't load the students";

function failStudents() {
  server.use(
    http.get(api('/admin/users'), async () => {
      await delay(200);
      return HttpResponse.json(
        { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
        { status: 500 },
      );
    }),
  );
}

describe.each([390, 1440])('at %i px, the first load fails', (width) => {
  it('Try again that fails too: the notice stays the whole time, then says so', async () => {
    viewport(width);
    failStudents();
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    await user.click(retry);
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('Loading students')).toBeNull();
    expect(
      await screen.findByText("Still couldn't load.", undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(retry).toHaveFocus();
    // Nothing loaded: never "No one is waiting right now".
    expect(screen.queryByText(/No one is waiting/)).toBeNull();
  });

  it('an automatic refetch (a poll) keeps the notice too', async () => {
    viewport(width);
    failStudents();
    const { queryClient } = renderApp('/admin/verifications', { persona: 'admin' });
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    act(() => retry.focus());
    void queryClient.refetchQueries();
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('Loading students')).toBeNull();
    expect(retry).toHaveFocus();
  });
});

/*
 * staff-r3-4 (already on main): a decision that landed after the admin had opened another student
 * moved the panel to the decided student's neighbour, a student they never picked.
 */
describe('a decision that lands after another student was opened', () => {
  function slowStatus(answer?: () => Response) {
    server.use(
      http.patch(api('/admin/users/:id/status'), async () => {
        await delay(400);
        return answer ? answer() : undefined;
      }),
    );
  }

  async function approveThenOpenAnother(width: number) {
    viewport(width);
    const app = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    const list = screen.getByRole('region', { name: 'Students' });
    const rows = within(list).getAllByRole('button', { name: /@/ });
    const third = rows[2];
    const thirdName = third.querySelector('.font-semibold')!.textContent;
    await app.user.click(screen.getByRole('button', { name: /^Approve( ID)?$/ }));
    return { ...app, list, third, thirdName };
  }

  it('desktop, approved: the student the admin opened stays open', async () => {
    slowStatus();
    const { user, third, thirdName } = await approveThenOpenAnother(1440);
    await user.click(third);
    await screen.findByRole('heading', { level: 2, name: thirdName });
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByRole('heading', { level: 2, name: thirdName })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Meera Vora' })).toBeNull();
    expect(document.activeElement).toBe(
      within(screen.getByRole('region', { name: 'Students' })).getByRole('button', {
        name: new RegExp(thirdName),
      }),
    );
  });

  it('desktop, decided by someone else first (409): the opened student stays open too', async () => {
    slowStatus(() =>
      HttpResponse.json(
        {
          error_code: 'INVALID_STATUS_TRANSITION',
          message: 'Already decided.',
          request_id: 'r',
        },
        { status: 409 },
      ),
    );
    const { user, third, thirdName } = await approveThenOpenAnother(1440);
    await user.click(third);
    await screen.findByRole('heading', { level: 2, name: thirdName });
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.getByRole('heading', { level: 2, name: thirdName })).toBeInTheDocument();
  });

  it('a phone: "All students", then another row: that student stays open', async () => {
    slowStatus();
    viewport(390);
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await user.click(screen.getByRole('button', { name: 'All students' }));
    const list = await screen.findByRole('region', { name: 'Students' });
    const rows = within(list).getAllByRole('button', { name: /@/ });
    const third = rows[2];
    const thirdName = third.querySelector('.font-semibold')!.textContent;
    await user.click(third);
    await screen.findByRole('heading', { level: 2, name: thirdName });
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByRole('heading', { level: 2, name: thirdName })).toBeInTheDocument();
  });

  it('no other student opened: the next one still opens after the decision', async () => {
    slowStatus();
    viewport(1440);
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Meera Vora' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('the last student on page 2: the page turns back on its own, and focus still moves on', async () => {
    viewport(1440);
    const aarav = db.users.find((u) => u.id === 'u-aarav')!;
    const sent = Date.parse(aarav.id_card_uploaded_at!);
    for (let i = 1; i <= 19; i += 1) {
      db.users.push({
        ...aarav,
        id: `u-extra-${i}`,
        full_name: `Extra Student ${String(i).padStart(2, '0')}`,
        email: `extra.${i}@ahduni.edu.in`,
        id_card_uploaded_at: new Date(sent + i * 60_000).toISOString(),
      });
    }
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    const pager = screen.getByRole('navigation', { name: 'Pages of students' });
    await user.click(within(pager).getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { level: 2, name: 'Extra Student 19' });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(await screen.findByText('Approved. Extra will get an email.')).toBeInTheDocument();
    // Page 2 is empty now: page 1 opens, and focus is not left on the page.
    await screen.findByText('Student 1 of 25', undefined, { timeout: 5000 });
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });
});

/*
 * Round 5 (staff-r4-1): the round-4 check compared the decided student with `selectedId`, which
 * goes stale: a row picked, then a search that hides them, shows the first match instead. After
 * deciding that student, focus fell to <body>, and a 409 "new photos" no longer kept them open.
 */
describe('a decision on the student shown after a search hid the one picked', () => {
  async function pickDiyaThenSearch(query: string) {
    viewport(1440);
    const app = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    const list = screen.getByRole('region', { name: 'Students' });
    await app.user.click(within(list).getByRole('button', { name: /Diya Joshi/ }));
    await screen.findByRole('heading', { level: 2, name: 'Diya Joshi' });
    await app.user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), query);
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' }, { timeout: 5000 });
    return app;
  }

  it('approved: focus goes to the next match’s name', async () => {
    const { user } = await pickDiyaThenSearch('sha');
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await waitFor(() => {
      const active = document.activeElement;
      expect(active?.tagName).toBe('H2');
      expect(active?.id).toBe('review-student-name');
    });
    expect(screen.queryByRole('heading', { level: 2, name: 'Riya Shah' })).toBeNull();
  });

  it('approved, the only match: focus goes to the page heading, never <body>', async () => {
    const { user } = await pickDiyaThenSearch('shah');
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'ID checks' })).toHaveFocus(),
    );
  });

  it('409 "new photos": the student stays open to look again', async () => {
    const { user } = await pickDiyaThenSearch('sha');
    const riya = db.users.find((u) => u.id === 'u-riya')!;
    riya.id_card_uploaded_at = new Date(mockNow().getTime() + 60_000).toISOString();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(
      await screen.findByText(
        'This student has sent new photos since you opened them. Please look again.',
      ),
    ).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });
});
