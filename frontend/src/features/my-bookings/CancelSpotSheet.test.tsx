import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http } from 'msw';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Booking } from '@/lib/api/types';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import { CancelSpotSheet } from './CancelSpotSheet';

/*
 * Review of #354 (student-3 / shared-2): Back while the cancel is being sent is ignored (so its
 * answer is always shown), but it used up the sheet's history entry: after a failed cancel the next
 * Back left the page (or closed the installed app) instead of closing the sheet. jsdom's real
 * history; the MSW mock backend.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(async () => {
  server.resetHandlers();
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  window.history.replaceState({ page: 'before' }, '');
  window.history.pushState({ page: 'book' }, '');
});

const booking: Booking = {
  id: 'b-seed-1',
  user_id: 'u-student-approved',
  venue_id: 1,
  sport_id: 1,
  booking_date: '2026-12-11',
  start_time: '2026-12-11T17:00:00+05:30',
  end_time: '2026-12-11T18:00:00+05:30',
  status: 'CONFIRMED',
  spot_no: 1,
  player_count: 1,
  cancellation_reason: null,
  cancelled_at: null,
  created_at: '2026-12-11T10:00:00+05:30',
  cancel_until: '2026-12-11T16:30:00+05:30',
  undo_until: null,
  can_cancel: true,
  booked_count: 1,
  capacity: 1,
  venue_name: 'Court 1',
  sport_name: 'Badminton',
};

const page = () => (window.history.state as Record<string, unknown> | null)?.page;
const mark = () => (window.history.state as Record<string, unknown> | null)?.__sheet;

async function pressBack() {
  await act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    window.history.back();
    await moved;
  });
}

function Page() {
  const [open, setOpen] = useState<Booking | null>(booking);
  return open ? <CancelSpotSheet booking={open} onClose={() => setOpen(null)} /> : <p>Your day</p>;
}

describe('CancelSpotSheet and the Back button', () => {
  it('Back while the cancel is being sent keeps the sheet; after it fails, Back closes it and stays', async () => {
    server.use(
      http.post(api('/bookings/:id/cancel'), async () => {
        await delay(500);
        return apiError(500, 'INTERNAL_ERROR', 'Something went wrong.');
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<Page />, { session: makeSession(makeMe()) });
    const sheet = screen.getByRole('alertdialog', { name: 'Cancel your 5:00 PM booking?' });
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));

    await pressBack();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(mark()).toBeDefined();

    expect(await within(sheet).findByText(/^Something went wrong\./)).toBeInTheDocument();
    await pressBack();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText('Your day')).toBeInTheDocument();
    expect(page()).toBe('book');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(page()).toBe('book');
  });

  it('"Keep my booking" cannot close the sheet while the cancel is on its way', async () => {
    server.use(
      http.post(api('/bookings/:id/cancel'), async () => {
        await delay(300);
        return apiError(500, 'INTERNAL_ERROR', 'Something went wrong.');
      }),
    );
    renderWithProviders(<Page />, { session: makeSession(makeMe()) });
    const sheet = screen.getByRole('alertdialog', { name: 'Cancel your 5:00 PM booking?' });
    const yes = within(sheet).getByRole('button', { name: 'Yes, cancel it' });
    const keep = within(sheet).getByRole('button', { name: 'Keep my booking' });
    // Both clicks before React re-renders (so `disabled` has not landed yet): only the in-flight
    // guard can keep the sheet, and its result, on screen.
    act(() => {
      yes.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      keep.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    expect(await within(sheet).findByText(/^Something went wrong\./)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  /*
   * Round 4 (student-r3-4): closed by Back, the sheet's entry stays as a Forward one. Forward
   * landed on it with nothing open, so the next Back did nothing visible. The page now steps back
   * off it: one Back then leaves.
   */
  it('closed by Back, then Forward: nothing opens, and one Back then leaves the page', async () => {
    renderWithProviders(<Page />, { session: makeSession(makeMe()) });
    screen.getByRole('alertdialog', { name: 'Cancel your 5:00 PM booking?' });
    await pressBack();
    expect(screen.getByText('Your day')).toBeInTheDocument();
    await act(async () => {
      const moved = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      );
      window.history.forward();
      await moved;
    });
    await vi.waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    expect(screen.getByText('Your day')).toBeInTheDocument();
    await pressBack();
    expect(page()).toBe('before');
  });
});
