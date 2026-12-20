import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { axeViolations, labelInNameMismatch } from '@/test/a11y';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import type { QuotaSummary } from './bookingUtils';
import { ConfirmBookingSheet, type ConfirmBookingSheetProps } from './ConfirmBookingSheet';

const slot: Slot = {
  start: '2026-12-19T19:00:00+05:30',
  end: '2026-12-19T20:00:00+05:30',
  capacity: 1,
  booked_count: 0,
  spots_left: 1,
  state: 'open',
  is_mine: false,
  my_booking_id: null,
  block_reason: null,
};
const court: CourtSlots = { venue_id: 3, name: 'Court 3', capacity: 1, slots: [slot] };
const SETTINGS = makeMe().settings;
// 2:20 PM IST on Sat 19 Dec: before the 6:30 PM cancel cut-off.
const NOW = Date.parse('2026-12-19T14:20:00+05:30');
const quota = (over: Partial<QuotaSummary> = {}): QuotaSummary => ({
  limit: 2,
  remaining: 2,
  scope: 'per_sport',
  usedUp: false,
  ...over,
});

function renderSheet(props: Partial<ConfirmBookingSheetProps> = {}) {
  const handlers = { onConfirm: vi.fn(), onClose: vi.fn() };
  renderWithProviders(
    <ConfirmBookingSheet
      court={court}
      slot={slot}
      sportName="Badminton"
      today="2026-12-19"
      when="today"
      settings={SETTINGS}
      serverNow={NOW}
      quota={quota({ remaining: 1 })}
      submitting={false}
      error={null}
      {...handlers}
      {...props}
    />,
    { session: makeSession(makeMe()) },
  );
  return { dialog: screen.getByRole('dialog', { name: 'Book this court?' }), ...handlers };
}

/** dt label → dd text, in order. */
function detailRows(dialog: HTMLElement) {
  return [...dialog.querySelectorAll('dl > div')].map((row) => [
    row.querySelector('dt')?.textContent,
    row.querySelector('dd > span')?.textContent,
  ]);
}

describe('ConfirmBookingSheet (AU Native, SPEC §4.6)', () => {
  it('shows the eyebrow, the title and every detail written out', () => {
    const { dialog } = renderSheet();
    expect(within(dialog).getByText('Check before you book')).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Book this court?' })).toBeInTheDocument();
    expect(detailRows(dialog)).toEqual([
      ['Sport', 'Badminton'],
      ['Court', 'Court 3'],
      ['Day', 'Today, Sat 19 Dec'],
      ['Time', '7:00 – 8:00 PM'],
      ['Where', 'University Centre, Level 1'],
    ]);
  });

  it('says the whole court is yours and that the second booking uses the last one', () => {
    const { dialog } = renderSheet();
    expect(within(dialog).getByText('The whole court, for you and your friends.')).toBeVisible();
    expect(
      within(dialog).getByText('This is your second booking today, so it uses the last one.'),
    ).toBeInTheDocument();
    // No cancel-window line in the sheet (the prototype has none; My bookings shows it).
    expect(within(dialog).queryByText(/Cancel free|Changed your mind|undo it within/)).toBeNull();
    expect(within(dialog).queryByText(/Cancelling is turned off/)).toBeNull();
  });

  it('says "1 of your 2" when bookings are left after this one', () => {
    const { dialog } = renderSheet({ quota: quota() });
    expect(within(dialog).getByText('This uses 1 of your 2 bookings today.')).toBeInTheDocument();
  });

  it('leaves the quota sentence out while the quota is unknown', () => {
    const { dialog } = renderSheet({ quota: null });
    expect(within(dialog).queryByText(/This (uses|is your)/)).not.toBeInTheDocument();
  });

  it('calls onChange with the row it belongs to, and Where has no Change', async () => {
    const onChange = vi.fn();
    const { dialog } = renderSheet({ onChange });
    const user = userEvent.setup();
    for (const field of ['sport', 'court', 'day', 'time'] as const) {
      await user.click(within(dialog).getByRole('button', { name: `Change ${field}` }));
      expect(onChange).toHaveBeenLastCalledWith(field);
    }
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(within(dialog).getAllByRole('button', { name: /^Change/ })).toHaveLength(4);
    expect(within(dialog).queryByRole('button', { name: 'Change where' })).not.toBeInTheDocument();
  });

  it('has no Change links when the page gives no onChange', () => {
    const { dialog } = renderSheet();
    expect(within(dialog).queryByRole('button', { name: /Change/ })).not.toBeInTheDocument();
  });

  it('omits the Where row for a sport with no known place', () => {
    const { dialog } = renderSheet({ sportName: 'Archery' });
    expect(detailRows(dialog).map(([label]) => label)).toEqual(['Sport', 'Court', 'Day', 'Time']);
    expect(within(dialog).getByText('Archery')).toBeInTheDocument();
  });

  it('writes another day without "Today"', () => {
    const { dialog } = renderSheet({
      slot: { ...slot, start: '2026-12-21T07:00:00+05:30', end: '2026-12-21T08:00:00+05:30' },
      when: 'on Mon, 21 Dec',
    });
    expect(detailRows(dialog)[2]).toEqual(['Day', 'Mon 21 Dec']);
    expect(detailRows(dialog)[3]).toEqual(['Time', '7:00 – 8:00 AM']);
    expect(
      within(dialog).getByText(
        'This is your second booking on Mon, 21 Dec, so it uses the last one.',
      ),
    ).toBeInTheDocument();
  });

  it('books with "Book the court" and closes with "Not now" and "Close"', async () => {
    const { dialog, onConfirm, onClose } = renderSheet();
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole('button', { name: 'Book the court' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('is busy while sending, and blocked while the slot is gone or cooling down', () => {
    const { dialog } = renderSheet({ submitting: true });
    expect(within(dialog).getByRole('button', { name: 'Book the court' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeDisabled();
  });

  it('says why the time can no longer be booked', () => {
    const { dialog } = renderSheet({ unavailableText: 'Someone just booked this court.' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Someone just booked this court.');
    expect(within(dialog).getByRole('button', { name: 'Book the court' })).toBeDisabled();
  });

  it('warns when the hour has already started', () => {
    const { dialog } = renderSheet({ serverNow: Date.parse('2026-12-19T19:10:00+05:30') });
    expect(
      within(dialog).getByText('This time has already started, so go to the court straight away.'),
    ).toBeInTheDocument();
    // Past the cancel cut-off: still no "Tapped by mistake? …" line (the Undo toast says it).
    expect(within(dialog).queryByText(/undo it within/)).toBeNull();
  });

  it('says when cancelling is turned off, since then a booking cannot be taken back', () => {
    const { dialog } = renderSheet({
      settings: { ...SETTINGS, enable_self_cancellation: false },
    });
    expect(
      within(dialog).getByText(
        'Cancelling is turned off by the sports office right now, so only book if you can come.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/Cancel free/)).toBeNull();
  });

  it('has no axe violations, and every Change name starts with its visible word', async () => {
    const { dialog } = renderSheet({ onChange: vi.fn() });
    expect(await axeViolations(dialog)).toEqual([]);
    for (const button of within(dialog).getAllByRole('button', { name: /^Change/ })) {
      expect(labelInNameMismatch(button)).toBeNull();
    }
  });
});
