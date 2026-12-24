import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerCompanions,
  bookButton,
  byWholeText,
  findSlotCell,
  freeCell,
} from '@/features/booking/board.testUtils';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { clearViewport, DESKTOP, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';
import { homeIndicatorSpaceBelow } from '../sheetLayout.testUtils';
import { watchReadOuts } from './readOuts.testUtils';

/*
 * Review of PR #354 (shared-1, 23 Dec 2026), on the real app with the MSW mock backend (mock clock
 * 2:20 PM, Badminton Court 1 free at 4 PM). Booking closes the Book sheet and shows "Booked. Undo"
 * in the same update, and cancelling from the rail's sheet shows "Your 4:00 PM booking is
 * cancelled." and closes it. Both toasts went into a brand-new live region, so screen readers did
 * not read them out.
 *
 * Round 2 (shared-r2-1): on Today below 1280px the roster is a sheet, and "Cancel this booking…"
 * opens the cancel sheet on top of it. Its toast ("Booking cancelled. … will get an email.") is
 * shown as the cancel sheet closes, and went into brand-new regions in the roster sheet.
 *
 * What counts as "read out": readOuts.testUtils.ts (here a frame is the end of every task).
 */
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  sessionStorage.clear();
});

async function book(user: ReturnType<typeof renderApp>['user']) {
  await user.click(await findSlotCell(freeCell('4:00 PM', 'Court 1')));
  const sheet = await screen.findByRole('dialog', { name: 'Book this court?' });
  await answerCompanions(user, sheet, '0');
  const heard = watchReadOuts({ eachTask: true });
  await user.click(bookButton(sheet));
  await screen.findByRole('heading', { name: "You're in!" });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  return heard;
}

describe('toasts shown as a sheet closes are read out (real Book page)', () => {
  it('booking: "Booked. Undo" lands in a live region that was already in the page (phone)', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/book', { persona: 'student_approved' });

    const heard = await book(user);

    const undo = await screen.findByText(/^Booked\. Undo within/);
    expect(heard.count(/Booked\. Undo within/)).toBe(1);
    expect(undo.closest('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    heard.stop();
  });

  it('cancelling from the rail: the cancelled toast is read out once, the Undo toast not again', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    (await book(user)).stop();
    await user.click(await screen.findByRole('button', { name: 'Done' }));

    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    const row = (await within(rail).findByText(byWholeText('4:00 – 5:00 PM · Court 1'))).closest(
      'li',
    )!;
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Cancel your 4:00 PM booking?' });
    const heard = watchReadOuts({ eachTask: true });
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));

    const done = await screen.findByText('Your 4:00 PM booking is cancelled.');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(heard.count('Your 4:00 PM booking is cancelled.')).toBe(1);
    expect(heard.count(/Booked\. Undo within/)).toBe(0);
    expect(done.closest('[aria-live="polite"]')).not.toBeNull();
    heard.stop();
  });
});

describe('a toast shown as the top sheet closes, over another sheet (real Today page)', () => {
  it.each([
    ['tablet', 1024],
    ['phone', 375],
  ])(
    'staff cancel on Today (%s): the cancel sheet closes over the roster sheet, the toast is read out once',
    async (_name, width) => {
      setViewport({ name: 'today', width });
      const { user } = renderApp('/admin/today', { persona: 'super_admin' });
      // Below 1280px the roster is a sheet. On a phone the games are cards; on a tablet, a board.
      const game =
        width < 768
          ? (await screen.findByText('Badminton · Court 1')).closest('button')!
          : await screen.findByRole('button', {
              name: /^Badminton Court 1, 2 PM \(now\): .+, booked by /,
            });
      await user.click(game);
      const roster = await screen.findByRole('dialog', { name: 'Badminton · Court 1' });
      await user.click(within(roster).getByRole('button', { name: 'Cancel this booking…' }));
      const cancel = await screen.findByRole('alertdialog', { name: /^Cancel .+'s booking\?$/ });
      fireEvent.change(within(cancel).getByLabelText(/Reason the student will see/), {
        target: { value: 'Court needs repair' },
      });

      const heard = watchReadOuts({ eachTask: true });
      await user.click(within(cancel).getByRole('button', { name: /^Cancel .+'s booking$/ }));

      const toast = await screen.findByText(/^Booking cancelled\. .+ will get an email\.$/);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      // The roster sheet is still open, and the toast sits in it, above its buttons.
      const rosterNow = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
      expect(rosterNow.contains(toast)).toBe(true);
      expect(heard.count(/^Booking cancelled\. .+ will get an email\.$/)).toBe(1);
      expect(toast.closest('[aria-live="polite"]')).not.toBeNull();
      // The roster has no footer: the toast still stays clear of an iPhone's home indicator
      // (round 4, shared-r3-3).
      expect(homeIndicatorSpaceBelow(toast, rosterNow)).toBe(true);
      heard.stop();
    },
  );
});
