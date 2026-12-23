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
import { bookButton, findSlotCell, freeCell } from './board.testUtils';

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
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8_000 });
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

async function findTab(name: string) {
  const links = await screen.findAllByRole('link', { name });
  return links[0];
}

describe('Book a court and the Back button (real browser history)', () => {
  it('leaving "You\'re in!" by the My bookings tab: Back comes to the board once, then leaves', async () => {
    const { user, path } = renderAppInBrowser();
    await goToBook(user);
    await user.click(await findSlotCell(FOUR_PM));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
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
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    const invite = await screen.findByRole('dialog', { name: 'Invite friends' });
    // The toast shows inside the open sheet (toastHost).
    await user.click(within(invite).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Booking undone. The court is free again.')).toBeInTheDocument();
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
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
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
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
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
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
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
});
