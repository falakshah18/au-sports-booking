import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createTestQueryClient } from '@/test/utils';
import { answerCompanions, bookButton, findSlotCell, freeCell } from './board.testUtils';

/*
 * A real double-click (or a double tap) lands both clicks before React re-renders the button as
 * busy, so `loading={mutation.isPending}` alone does not stop the second request. Against the
 * real API the second request fails (409 ALREADY_BOOKED_THIS_SLOT after a booking, 400
 * CANCELLATION_WINDOW_CLOSED after a cancel) and, because TanStack Query only runs the callbacks
 * of the latest mutate() call, the student saw that failure instead of the success that really
 * happened. Found in the browser against the real API (#86, PR #261).
 */
// Generous waits: a loaded CI runner took 6 s to render "You're in!" once (15 Dec 2026).
vi.setConfig({ testTimeout: 40_000 });
configure({ asyncUtilTimeout: 15_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

function renderApp(path: string) {
  const user = userEvent.setup();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { user };
}

/** Count POSTs whose path matches `pattern`. */
function countPosts(pattern: RegExp) {
  const seen = { count: 0 };
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'POST' && pattern.test(new URL(request.url).pathname)) seen.count += 1;
  });
  return seen;
}

/** Two clicks in the same frame, as a fast double-click delivers them. */
function doubleClick(button: HTMLElement) {
  act(() => {
    button.click();
    button.click();
  });
}

async function openFourPm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await findSlotCell(freeCell('4:00 PM', 'Court 1')));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, dialog, '0');
  return dialog;
}

describe('double-click never sends a booking or cancel twice', () => {
  it('"Book Court 1, 4–5 PM": one POST /bookings and the student sees "You\'re in!"', async () => {
    const posts = countPosts(/\/bookings$/);
    const { user } = renderApp('/book?sport=1');
    const dialog = await openFourPm(user);
    const before = db.bookings.length;
    doubleClick(bookButton(dialog));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts.count).toBe(1);
    expect(db.bookings.length).toBe(before + 1);
    expect(screen.queryByText('You already booked a court at this time.')).not.toBeInTheDocument();
  });

  it('"Undo": one cancel and the "Booking undone" toast, never a "too late" error', async () => {
    const cancels = countPosts(/\/bookings\/[^/]+\/cancel$/);
    const { user } = renderApp('/book?sport=1');
    const dialog = await openFourPm(user);
    await user.click(bookButton(dialog));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    doubleClick(undo);
    expect(
      await screen.findByText('Booking undone. The court is available again.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(cancels.count).toBe(1));
    expect(
      screen.queryByText("It's too late to cancel this booking yourself."),
    ).not.toBeInTheDocument();
  });

  it('"Cancel booking": one cancel and the success toast, never a "too late" error', async () => {
    const cancels = countPosts(/\/bookings\/[^/]+\/cancel$/);
    const { user } = renderApp('/my-bookings');
    // My bookings cancels in an inline panel (AU Native SPEC §4.8), not a sheet.
    await user.click((await screen.findAllByRole('button', { name: 'Cancel' }))[0]);
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    doubleClick(within(panel).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText(/^Your .+ booking is cancelled\.$/)).toBeInTheDocument();
    expect(cancels.count).toBe(1);
    expect(
      screen.queryByText("It's too late to cancel this booking yourself."),
    ).not.toBeInTheDocument();
  });
});
