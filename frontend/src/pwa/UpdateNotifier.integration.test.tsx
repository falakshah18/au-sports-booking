import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { findSlotCell, freeCell } from '@/features/booking/board.testUtils';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { fakeUpdater, passTime } from '@/test/install';
import { createTestQueryClient } from '@/test/utils';
import { RELOAD_WAIT_MS, UpdateNotifier } from './UpdateNotifier';

/*
 * The update toast's Reload in the whole app (real routes, guards, layouts, lazy pages) against
 * the MSW mock backend, mounted as App.tsx mounts it (review of #354, round 3b): focus stays on
 * the page when Reload takes its toast away, and a reload that does not happen says so.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-11T14:20:00+05:30') });
});
afterEach(() => {
  vi.useRealTimers();
});

const FAILED = "The app didn't reload. Try again, or close the app and open it again.";

function renderBook() {
  setPersonaId('student_approved');
  ensureMockCsrfCookie();
  const updater = fakeUpdater(true);
  const reload = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ToastProvider>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/book'] })} />
        <UpdateNotifier updater={updater} reload={reload} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return { updater, reload, user };
}

describe('Reload on the update toast, on Book a court', () => {
  it('by keyboard: focus back on the free hour it came from; then "Reloading…"; then the failure, and Try again', async () => {
    const { updater, reload, user } = renderBook();
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    const cell = await findSlotCell(freeCell('4:00 PM', 'Court 1'));
    cell.focus();
    const reloadButton = screen.getByRole('button', { name: 'Reload' });
    reloadButton.focus();

    await user.keyboard('{Enter}');

    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(cell).toHaveFocus();
    expect(screen.getByText('Reloading…')).toBeInTheDocument();

    await passTime(RELOAD_WAIT_MS);

    expect(screen.getByText(FAILED).closest('[aria-live]')).toHaveAttribute(
      'aria-live',
      'assertive',
    );
    expect(cell).toHaveFocus(); // the message does not take focus
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    await user.keyboard('{Enter}');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(cell).toHaveFocus();
    expect(screen.getByText('Reloading…')).toBeInTheDocument();
  }, 30_000);

  it('with the booking sheet open, the toast is in the sheet and Reload keeps focus in it', async () => {
    const { updater, user } = renderBook();
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    await user.click(await findSlotCell(freeCell('4:00 PM', 'Court 1')));
    const sheet = await screen.findByRole('dialog', { name: 'Book this court?' });
    await passTime(300); // the sheet's toast slot is ready; the toast moves into it
    const reloadButton = within(sheet).getByRole('button', { name: 'Reload' });
    reloadButton.focus();

    await user.keyboard('{Enter}');

    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
    expect(sheet.contains(document.activeElement)).toBe(true);
    await passTime(RELOAD_WAIT_MS);
    // Said where it can be heard: inside the open sheet, not behind it.
    expect(within(sheet).getByText(FAILED)).toBeInTheDocument();
    await act(async () => {
      await user.keyboard('{Escape}');
    });
    expect(screen.queryByRole('dialog', { name: 'Book this court?' })).not.toBeInTheDocument();
    expect(screen.getByText(FAILED)).toBeInTheDocument();
  }, 30_000);
});
