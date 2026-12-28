import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import {
  answerCompanions,
  bookButton,
  findSlotCell,
  freeCell,
} from '@/features/booking/board.testUtils';
import { clearCsrfCookie, renderApp } from '@/test/app';

/*
 * Adversarial flows through the whole app (router + guards + MSW mock backend): double submits,
 * missing CSRF cookie, rate limits, network loss, keyboard-only use, stale data, odd names and
 * permissions that change mid-session. Mock clock: Fri 11 Dec 2026, 2:20 PM IST.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  clearCsrfCookie();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

function countRequests(method: string, suffix: string) {
  const seen: Request[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && new URL(request.url).pathname.endsWith(suffix)) {
      seen.push(request);
    }
  });
  return seen;
}

const FOUR_PM = freeCell('4:00 PM', 'Court 1');

async function openSheet() {
  const app = renderApp('/book');
  // The courts × times board: tap the 4 PM cell of Court 1.
  await app.user.click(await findSlotCell(FOUR_PM));
  const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(app.user, dialog, '0');
  return { ...app, dialog };
}

describe('booking under attack', () => {
  it('books once on a double-click of "Book the court"', async () => {
    const posts = countRequests('POST', '/bookings');
    const { user, dialog } = await openSheet();
    await user.dblClick(bookButton(dialog));
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0].headers.get('X-CSRF-Token')).toBe('mock-csrf-token');
  });

  it('keeps the sheet open with a plain sentence when the CSRF cookie is gone', async () => {
    const before = db.bookings.length;
    const { user, dialog } = await openSheet();
    clearCsrfCookie();
    await user.click(bookButton(dialog));
    expect(
      await within(dialog).findByText(
        'Your session needs a refresh. Reload the page and try again.',
      ),
    ).toBeVisible();
    expect(db.bookings.length).toBe(before);
    expect(screen.queryByText(/CSRF/)).not.toBeInTheDocument();
  });

  it('says "too many tries" on 429, waits out Retry-After, then lets the student try again', async () => {
    server.use(
      http.post(api('/bookings'), () =>
        HttpResponse.json(
          { error_code: 'RATE_LIMITED', message: 'Too many requests' },
          { status: 429, headers: { 'Retry-After': '1' } },
        ),
      ),
    );
    const { user, dialog } = await openSheet();
    await user.click(bookButton(dialog));
    expect(
      await within(dialog).findByText('Too many tries. Please wait a few seconds and try again.'),
    ).toBeVisible();
    expect(bookButton(dialog)).toBeDisabled();
    await waitFor(() => expect(bookButton(dialog)).toBeEnabled());
  });

  it('keeps the sheet and says the server could not be reached when the network drops', async () => {
    server.use(http.post(api('/bookings'), () => HttpResponse.error()));
    const { user, dialog } = await openSheet();
    await user.click(bookButton(dialog));
    expect(
      await within(dialog).findByText(
        "We couldn't reach the server. Check your connection and try again.",
      ),
    ).toBeVisible();
  });

  it('shows the button as busy while a slow request is in flight (no second submit possible)', async () => {
    server.use(
      http.post(api('/bookings'), async () => {
        await delay(400);
        return undefined;
      }),
    );
    const posts = countRequests('POST', '/bookings');
    const { user, dialog } = await openSheet();
    const button = bookButton(dialog);
    await user.click(button);
    // Busy, not `disabled`: it keeps focus while the request runs (22 Dec 2026, Button.tsx).
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).toHaveAttribute('aria-busy', 'true');
    await user.click(button);
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it('shows the new booking in My bookings straight after booking (no stale list)', async () => {
    const { user, dialog, router } = await openSheet();
    // My bookings was already loaded (and cached) before the booking.
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    await router.navigate('/my-bookings');
    expect(await screen.findByText(/4:00 – 5:00 PM/)).toBeInTheDocument();
  });

  it('can be done with the keyboard only, and Escape closes the sheet', async () => {
    const { user } = renderApp('/book');
    // The free cell is a plain button in the tab order: focus it and press Enter.
    const cell = await findSlotCell(FOUR_PM);
    cell.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Focus returns to the slot that opened the sheet; Space opens it again and Tab reaches Book.
    await waitFor(() => expect(screen.getByRole('button', { name: FOUR_PM })).toHaveFocus());
    await user.keyboard(' ');
    const again = await screen.findByRole('dialog', { name: 'Book this court?' });
    const companionsInput = within(again).getByLabelText('How many people are coming with you?');
    for (let i = 0; i < 12 && document.activeElement !== companionsInput; i += 1) {
      await user.tab();
    }
    expect(companionsInput).toHaveFocus();
    await user.keyboard('0');
    const book = bookButton(again);
    for (let i = 0; i < 12 && document.activeElement !== book; i += 1) await user.tab();
    expect(book).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: "You're in!" })).toHaveFocus();
  });

  it('keeps cells that cannot be booked reachable by keyboard, and Enter on them does nothing', async () => {
    const { user } = renderApp('/book');
    const booked = await findSlotCell('2:00 PM, Booked, Court 1, by someone else');
    expect(booked).toHaveAttribute('aria-disabled', 'true');
    expect(booked).not.toBeDisabled();
    booked.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the Undo toast when the booking is cancelled in My bookings (no stale Undo)', async () => {
    // Found in the browser (22 Dec): book, open My bookings and cancel there within 3 minutes;
    // the "Booked. Undo within 3 min" toast stayed, and its Undo then said "too late".
    const { user, dialog, router } = await openSheet();
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

    await router.navigate('/my-bookings');
    const fourPm = (await screen.findByRole('heading', { name: '4:00 – 5:00 PM' })).closest('li')!;
    await user.click(within(fourPm).getByRole('button', { name: 'Cancel' }));
    await user.click(within(fourPm).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('Your 4:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.queryByText(/^Booked\. Undo within/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByText("It's too late to cancel this booking yourself.")).toBeNull();
  });

  it("keeps another booking's Undo toast when a different booking is cancelled", async () => {
    const { user, dialog, router } = await openSheet();
    await user.click(bookButton(dialog));
    await screen.findByRole('heading', { name: "You're in!" });

    // Ananya's Table tennis booking (5 PM) is cancelled; the 4 PM Badminton Undo stays.
    await router.navigate('/my-bookings');
    const fivePm = (await screen.findByRole('heading', { name: '5:00 – 6:00 PM' })).closest('li')!;
    await user.click(within(fivePm).getByRole('button', { name: 'Cancel' }));
    await user.click(within(fivePm).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('Your 5:00 PM booking is cancelled.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('says plainly when no sport is open', async () => {
    for (const sport of db.sports) sport.is_active = false;
    renderApp('/book');
    expect(await screen.findByText('No courts are open for booking today.')).toBeVisible();
  });

  it('shows very long, RTL and emoji court names as text', async () => {
    const long = `Court ${'Ω'.repeat(120)}`;
    db.venues.find((v) => v.id === 1)!.name = long;
    db.venues.find((v) => v.id === 2)!.name = 'ملعب ٢ 🏸';
    const { user } = renderApp('/book');
    // Every cell names its court, and the pinned row heads show the names as text.
    expect(
      await screen.findByRole('button', { name: `2:00 PM, Booked, ${long}, by someone else` }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '2:00 PM, Booked, ملعب ٢ 🏸, by someone else' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: long })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'ملعب ٢ 🏸' })).toBeInTheDocument();
    // The confirm sheet and its button say the long name too, as text.
    await user.click(screen.getByRole('button', { name: freeCell('4:00 PM', long) }));
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(within(dialog).getByRole('button', { name: `Book ${long}, 4–5 PM` })).toBeVisible();
  });
});

describe('permissions that change mid-session', () => {
  it('refetches GET /me after a 403 FORBIDDEN_ROLE and leaves the page the role lost', async () => {
    const me = countRequests('GET', '/me');
    const { user, router } = renderApp('/admin/settings', { persona: 'super_admin' });
    await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    const meBefore = me.length;

    // Another Super admin makes Sonia an Admin while she has Booking rules open.
    db.users.find((u) => u.id === 'u-sonia')!.role = 'admin';
    await user.click(screen.getByRole('button', { name: 'Increase Each booking lasts' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(me.length).toBeGreaterThan(meBefore));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(
      await screen.findByText(
        "You don't have access to this. Ask a Super admin if something needs fixing.",
      ),
    ).toBeVisible();
    expect(db.settings.slot_duration_mins).toBe(60);
    const nav = screen.getByRole('navigation', { name: 'Staff' });
    await waitFor(() =>
      expect(within(nav).queryByRole('link', { name: /Booking rules/ })).toBeNull(),
    );
  });
});
