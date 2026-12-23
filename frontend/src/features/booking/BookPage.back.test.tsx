import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http } from 'msw';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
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
});
