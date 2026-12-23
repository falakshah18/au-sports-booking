import { configure, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bookButton,
  byWholeText,
  findSlotCell,
  freeCell,
} from '@/features/booking/board.testUtils';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { clearViewport, DESKTOP, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';

/*
 * Review of PR #354 (shared-1, 23 Dec 2026), on the real app with the MSW mock backend (mock clock
 * 2:20 PM, Badminton Court 1 free at 4 PM). Booking closes the Book sheet and shows "Booked. Undo"
 * in the same update, and cancelling from the rail's sheet shows "Your 4:00 PM booking is
 * cancelled." and closes it. Both toasts went into a brand-new live region, so screen readers did
 * not read them out. A message is read out when it is added to a live region that was already in
 * the page and stays there; these tests check that DOM rule.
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

/** Every text added, from now on, to a live region that was in the page now and still is. */
function watchReadOuts() {
  const before = new Set(document.querySelectorAll('[aria-live]'));
  const seen: MutationRecord[] = [];
  const observer = new MutationObserver((records) => seen.push(...records));
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    const records = [...seen, ...observer.takeRecords()];
    observer.disconnect();
    const texts: string[] = [];
    for (const record of records) {
      const region = record.target instanceof Element ? record.target.closest('[aria-live]') : null;
      if (!region || !region.isConnected || !before.has(region)) continue;
      for (const node of record.addedNodes) if (node.textContent) texts.push(node.textContent);
    }
    return texts;
  };
}

async function book(user: ReturnType<typeof renderApp>['user']) {
  await user.click(await findSlotCell(freeCell('4:00 PM', 'Court 1')));
  const sheet = await screen.findByRole('dialog', { name: 'Book this court?' });
  const readOuts = watchReadOuts();
  await user.click(bookButton(sheet));
  await screen.findByRole('heading', { name: "You're in!" });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  return readOuts;
}

describe('toasts shown as a sheet closes are read out (real Book page)', () => {
  it('booking: "Booked. Undo" lands in a live region that was already in the page (phone)', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/book', { persona: 'student_approved' });

    const readOuts = await book(user);

    const undo = await screen.findByText(/^Booked\. Undo within/);
    const heard = readOuts().filter((text) => /Booked\. Undo within/.test(text));
    expect(heard).toHaveLength(1);
    expect(undo.closest('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('cancelling from the rail: the cancelled toast is read out once, the Undo toast not again', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await book(user);
    await user.click(await screen.findByRole('button', { name: 'Done' }));

    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    const row = (await within(rail).findByText(byWholeText('4:00 – 5:00 PM · Court 1'))).closest(
      'li',
    )!;
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Cancel your 4:00 PM booking?' });
    const readOuts = watchReadOuts();
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel it' }));

    const done = await screen.findByText('Your 4:00 PM booking is cancelled.');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const heard = readOuts();
    expect(heard.filter((text) => text.includes('Your 4:00 PM booking is cancelled.'))).toEqual([
      'Your 4:00 PM booking is cancelled.',
    ]);
    expect(heard.some((text) => /Booked\. Undo within/.test(text))).toBe(false);
    expect(done.closest('[aria-live="polite"]')).not.toBeNull();
  });
});
