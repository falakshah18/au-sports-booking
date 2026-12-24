import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http } from 'msw';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { mockToday } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createTestQueryClient } from '@/test/utils';
import { answerCompanions, bookButton, findSlotCell, freeCell } from './board.testUtils';

/*
 * The Back button on Book a court, through the whole app (real routes, StudentLayout and its
 * bottom tabs) with the browser's real history (createBrowserRouter on jsdom's history), against
 * the MSW mock backend as "Student – approved".
 *
 * Review of #354:
 * - student-2: leaving "You're in!" by a bottom tab left its history entry behind, so Back from
 *   My bookings came to the board and the next Back went /book → /book (nothing happened).
 * - student-3 / shared-2: Back while the booking was being sent used up the sheet's entry, so after
 *   a failed request the next Back left the page (or closed the installed app).
 */
vi.setConfig({ testTimeout: 45_000 });
configure({ asyncUtilTimeout: 15_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(async () => {
  server.resetHandlers();
  // A sheet left open is unmounted by RTL: let its history entry come off before the next test.
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

const FOUR_PM = freeCell('4:00 PM', 'Court 1');

/** The whole app on the browser's history, starting on Profile (the page before Book). */
function renderAppInBrowser() {
  window.history.replaceState(null, '', '/profile');
  const router = createBrowserRouter(routes);
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const path = () => window.location.pathname;
  return { user, router, path };
}

/** history.back() and wait for the browser to move. */
async function pressBack() {
  await act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    window.history.back();
    await moved;
  });
}

async function goToBook(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { level: 1, name: 'Profile' });
  await user.click(await findTab('Book'));
  await findSlotCell(FOUR_PM);
}

async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, dialog, '0');
  return dialog;
}

async function findTab(name: string) {
  const links = await screen.findAllByRole('link', { name });
  return links[0];
}

describe('Book a court and the Back button (real browser history)', () => {
  it('leaving "You\'re in!" by the My bookings tab: Back comes to the board once, then leaves', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(bookButton(dialog));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();

    await user.click(await findTab('My bookings'));
    expect(await screen.findByRole('heading', { level: 1, name: 'My bookings' })).toBeVisible();

    await pressBack();
    await waitFor(() => expect(path()).toBe('/book'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();

    // One more Back leaves Book a court (to Profile), not /book again.
    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  it('Undo in the toast while the Invite sheet is open on "You\'re in!": one Back then leaves Book', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas (invite card)
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    // The toast shows inside the open sheet (toastHost).
    await user.click(within(invite).getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    expect(await findSlotCell(FOUR_PM)).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect((window.history.state as Record<string, unknown> | null)?.__sheet).toBeUndefined();

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
    vi.mocked(console.error).mockRestore();
  });

  it('Back while the booking is being sent keeps the sheet; after it fails, Back closes it and stays', async () => {
    server.use(
      http.post(api('/bookings'), async () => {
        await delay(600);
        return apiError(500, 'INTERNAL_ERROR', 'Something went wrong.');
      }),
    );
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(bookButton(dialog));

    // Back during the request: the sheet stays (closing would drop the booking's answer).
    await pressBack();
    expect(screen.getByRole('dialog', { name: 'Book this court?' })).toBeInTheDocument();
    expect(path()).toBe('/book');

    // The request fails: the error stays in the sheet for a retry.
    expect(
      await within(screen.getByRole('dialog', { name: 'Book this court?' })).findByText(
        /^Something went wrong\./,
      ),
    ).toBeInTheDocument();

    // Back now closes the sheet and stays on Book a court.
    await pressBack();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Book this court?' })).not.toBeInTheDocument(),
    );
    expect(path()).toBe('/book');
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');

    // And the next Back leaves the page as usual.
    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  /*
   * Round 3 (student-r2-2): a link to Book a court itself while "You're in!" shows (the Book tab,
   * the desktop Book link, the wordmark) replaced its entry with one with no mark, and "You're
   * in!" stayed. Done then left /book on /book, so the first Back did nothing.
   */
  async function bookFourPm(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(bookButton(dialog));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
  }

  it.each([
    ['the Book tab', 'Book'],
    ['the wordmark', 'Ahmedabad University Sports Booking home'],
  ])('%s on "You\'re in!" shows the board, and one Back then leaves Book', async (_, name) => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    const before = window.history.length;

    await user.click(await findTab(name));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: "You're in!" })).not.toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');
    expect(window.history.length).toBe(before);

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  it('the Book tab on "You\'re in!" with ?sport= in the address: the board, and one Back leaves', async () => {
    const { user, router, path } = renderAppInBrowser();
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    // The sport in the address (a sport tile puts it there), so the Book tab (plain /book) is a Push.
    await act(() => router.navigate('/book?sport=1'));
    await bookFourPm(user);
    expect(window.location.search).toBe('?sport=1');

    await user.click(await findTab('Book'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: "You're in!" })).not.toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  it('Done after "You\'re in!" from an Invite friends link: one Back then leaves Book', async () => {
    const { user, router, path } = renderAppInBrowser();
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    const start = encodeURIComponent(`${mockToday()}T16:00:00+05:30`);
    await act(() => router.navigate(`/book?sport=1&venue=1&start=${start}`));
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  it('the sheet opened from an Invite friends link and closed with Close: one Back then leaves Book', async () => {
    const { user, router, path } = renderAppInBrowser();
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    const start = encodeURIComponent(`${mockToday()}T16:00:00+05:30`);
    await act(() => router.navigate(`/book?sport=1&venue=1&start=${start}`));
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Book this court?' })).not.toBeInTheDocument(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  /* Break it: taps that land before "You're in!"'s entry has come off (a double tap). */
  it('a double tap on the Book tab on "You\'re in!": the board, and one Back leaves Book', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    const tab = await findTab('Book');
    act(() => {
      fireEvent.click(tab);
      fireEvent.click(tab);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/book');

    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  it('Done and at once the My bookings tab: My bookings, then Back to the board, then Profile', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    const done = screen.getByRole('button', { name: 'Done' });
    const tab = await findTab('My bookings');
    act(() => {
      fireEvent.click(done);
      fireEvent.click(tab);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'My bookings' })).toBeVisible();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(path()).toBe('/my-bookings');

    await pressBack();
    await waitFor(() => expect(path()).toBe('/book'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  });

  /*
   * Round 4 (student-r3-1, student-r3-4, shared-r3-2): a sheet closed (Close, Back, Done) leaves
   * its entry as a Forward one. Forward landed on it, and then every link on the page did nothing
   * (held for a Back that never came), and the next Back opened the last link tapped.
   */
  async function forward() {
    await act(async () => {
      const moved = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      );
      window.history.forward();
      await moved;
    });
  }
  const sheetMark = () => (window.history.state as Record<string, unknown> | null)?.__sheet;

  async function expectLinkThenBackTwice(path: () => string) {
    expect(await screen.findByRole('heading', { level: 1, name: 'My bookings' })).toBeVisible();
    expect(path()).toBe('/my-bookings');
    await pressBack();
    await waitFor(() => expect(path()).toBe('/book'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a court' })).toBeVisible();
    await pressBack();
    await waitFor(() => expect(path()).toBe('/profile'));
  }

  it.each([
    ['Close', 'close'],
    ['Back', 'back'],
  ])(
    'the sheet closed with %s, then Forward, then the My bookings tab: it opens',
    async (_, how) => {
      const { user, path } = renderAppInBrowser();
      await goToBook(user);
      await user.click(await findSlotCell(FOUR_PM));
      const dialog = await openConfirm(user);
      if (how === 'close') await user.click(within(dialog).getByRole('button', { name: 'Close' }));
      else await pressBack();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(sheetMark()).toBeUndefined());

      await forward();
      await waitFor(() => expect(sheetMark()).toBeUndefined());
      expect(path()).toBe('/book');
      await user.click(await findTab('My bookings'));
      await expectLinkThenBackTwice(path);
    },
  );

  it('Done on "You\'re in!", then Forward, then the My bookings tab: it opens', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(sheetMark()).toBeUndefined());

    await forward();
    await waitFor(() => expect(sheetMark()).toBeUndefined());
    await user.click(await findTab('My bookings'));
    await expectLinkThenBackTwice(path);
  });

  it('a tab tapped the moment Forward lands (before the page steps back off): it opens', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await openConfirm(user);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(sheetMark()).toBeUndefined());
    const tab = await findTab('My bookings');
    window.addEventListener('popstate', () => fireEvent.click(tab), { once: true });

    await forward();
    await expectLinkThenBackTwice(path);
  });

  it('Invite closed with Back on "You\'re in!", Forward, a tab at once: it opens, Back comes to the board', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas (invite card)
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    await screen.findByRole('dialog', { name: 'Invite friends' });
    await pressBack();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Invite friends' })).not.toBeInTheDocument(),
    );
    const tab = await findTab('My bookings');
    window.addEventListener('popstate', () => fireEvent.click(tab), { once: true });

    // Forward lands on the Invite sheet's entry; the page steps back onto "You're in!"'s.
    await forward();
    await expectLinkThenBackTwice(path);
    vi.mocked(console.error).mockRestore();
  });

  /*
   * Round 4 (student-r3-6): the Undo toast goes with the student to other pages. Undo there took
   * the toast, and the focused button with it, away; Book a court, which moves focus after an
   * Undo, was gone, so focus fell to <body>.
   */
  it('Undo in the booking toast on My bookings keeps focus on the page, not <body>', async () => {
    const { user } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(await findTab('My bookings'));
    const heading = await screen.findByRole('heading', { level: 1, name: 'My bookings' });
    // The page's own heading focus (RouteAnnouncer) has run.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    const undo = screen.getByRole('button', { name: 'Undo' });
    undo.focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(document.activeElement).not.toBe(document.body);
    expect(heading).toHaveFocus();
  });

  /*
   * Round 5 (student-r4-2 / shared-r4-1): the toast's own "return focus" sent focus back to where
   * Undo was reached from. On My bookings that was the row's Cancel, which the undo removes (focus
   * fell to <body>); on Book a court it was a bottom tab or the heading, and undo() then left it
   * there instead of moving to the court just freed. undo() alone owns focus now.
   */
  it("Undo reached by Tab from the row's Cancel on My bookings: focus on the heading, not <body> (round 5)", async () => {
    const { user } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(await findTab('My bookings'));
    const heading = await screen.findByRole('heading', { level: 1, name: 'My bookings' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    const list = await screen.findByRole('list', { name: 'Upcoming bookings' });
    const row = within(list).getByRole('heading', { name: '4:00 – 5:00 PM' }).closest('li')!;
    within(row).getByRole('button', { name: 'Cancel' }).focus();
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).not.toBe(document.body);
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(list).queryByRole('heading', { name: '4:00 – 5:00 PM' })).toBeNull(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(document.activeElement).not.toBe(document.body);
    expect(heading).toHaveFocus();
  });

  it('Undo reached by Tab from a bottom tab on Book a court: focus goes to the court just freed (round 5)', async () => {
    const { user } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await findSlotCell('4:00 PM, Yours, Court 1');
    (await findTab('Profile')).focus();
    screen.getByRole('button', { name: 'Undo' }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).not.toBe(document.body);
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
  });

  it('Undo tapped (Safari: focus stays on <body>) on Book a court: focus goes to the court just freed (round 5)', async () => {
    const { user } = renderAppInBrowser();
    await goToBook(user);
    await bookFourPm(user);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await findSlotCell('4:00 PM, Yours, Court 1');
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
  });
});
