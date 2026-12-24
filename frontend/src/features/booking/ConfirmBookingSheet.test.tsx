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
  it('shows the eyebrow, the photo with where it is, the title and every detail written out', () => {
    const { dialog } = renderSheet();
    expect(within(dialog).getByText('Check and confirm')).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Book this court?' })).toBeInTheDocument();
    // The sport's photo (decorative) with a location pill; so no Where row.
    const photo = dialog.querySelector('img');
    expect(photo).toHaveAttribute('alt', '');
    expect(photo).toHaveAttribute('loading', 'eager');
    expect(photo?.getAttribute('src')).toMatch(/\.webp$/);
    expect(within(dialog).getByText('University Centre, Level 1')).toBeInTheDocument();
    expect(detailRows(dialog)).toEqual([
      ['Sport', 'Badminton'],
      ['Court', 'Court 3'],
      ['Day', 'Today, Sat 19 Dec'],
      ['Time', '7:00 – 8:00 PM'],
      ['Booking', 'The whole court, for you and your friends'],
    ]);
    expect(dialog.textContent).not.toMatch(/\bAU\b|spot/i);
  });

  it('asks for the ID card and says that the second booking uses the last one', () => {
    const { dialog } = renderSheet();
    expect(within(dialog).getByText('Bring your Ahmedabad University ID card.')).toBeVisible();
    expect(
      within(dialog).getByText('This is your second booking today, so it uses the last one.'),
    ).toBeInTheDocument();
    // No cancel-window line in the sheet (the prototype has none; My bookings shows it).
    expect(
      within(dialog).queryByText(/Cancel until|Cancel any time|Changed your mind|undo it within/),
    ).toBeNull();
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

  it('a sport with no photo and no known place: no picture and no Where row', async () => {
    const { dialog } = renderSheet({ sportName: 'Archery' });
    const user = userEvent.setup();
    expect(dialog.querySelector('img')).toBeNull();
    expect(detailRows(dialog).map(([label]) => label)).toEqual([
      'Sport',
      'Court',
      'Day',
      'Time',
      'Booking',
    ]);
    expect(within(dialog).getByText('Archery')).toBeInTheDocument();
    const book = within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' });
    expect(book).toBeDisabled();
    await user.type(within(dialog).getByLabelText('How many people are coming with you?'), '0');
    expect(book).toBeEnabled();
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

  it('books with one button that names the court and time, and closes with "Close"', async () => {
    const { dialog, onConfirm, onClose } = renderSheet();
    const user = userEvent.setup();
    const book = within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' });
    // Named by its own text, so the name is exactly what is drawn.
    expect(book).not.toHaveAttribute('aria-label');
    expect(book).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    expect(within(dialog).getByText('Total party size: 3 (you + 2).')).toBeInTheDocument();
    await user.click(book);
    expect(onConfirm).toHaveBeenCalledWith(2);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // One action: no "Not now" (Close and Escape do that).
    expect(within(dialog).queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports + / - stepper and any non-negative number for any sport (#348)', async () => {
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const minus = within(dialog).getByRole('button', { name: 'Fewer people' });
    const plus = within(dialog).getByRole('button', { name: 'More people' });
    await user.click(minus);
    expect(input).toHaveValue(0);
    expect(minus).toBeDisabled();
    expect(within(dialog).getByText('Total party size: 1 (just you).')).toBeInTheDocument();
    await user.click(plus);
    expect(input).toHaveValue(1);
    expect(minus).toBeEnabled();
    await user.clear(input);
    await user.type(input, '25');
    expect(within(dialog).getByText('Total party size: 26 (you + 25).')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' }));
    expect(onConfirm).toHaveBeenCalledWith(25);
  });

  it('rejects a count that would overflow the stored party size (#348)', async () => {
    const { dialog } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const book = within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' });
    await user.type(input, '2147483647');
    expect(
      within(dialog).getByText('Enter a whole number from 0 to 2,14,74,83,646.'),
    ).toBeInTheDocument();
    expect(book).toBeDisabled();
    await user.clear(input);
    await user.type(input, '2147483646');
    expect(
      within(dialog).getByText('Total party size: 2147483647 (you + 2147483646).'),
    ).toBeInTheDocument();
    expect(book).toBeEnabled();
  });

  it.each([
    ['11:00', '12:00', 'Book Court 3, 11:00 AM – 12:00 PM'],
    ['12:00', '13:00', 'Book Court 3, 12–1 PM'],
    ['19:00', '19:30', 'Book Court 3, 7:00 – 7:30 PM'],
    ['23:00', '23:59', 'Book Court 3, 11:00 – 11:59 PM'],
  ])('names a %s–%s slot plainly on the button', (from, to, name) => {
    const { dialog } = renderSheet({
      slot: { ...slot, start: `2026-12-19T${from}:00+05:30`, end: `2026-12-19T${to}:00+05:30` },
    });
    expect(within(dialog).getByRole('button', { name })).toBeInTheDocument();
  });

  it('keeps a very long court name whole in the button and the rows', () => {
    const long = 'Practice court behind the University Centre near the north gate (indoor) 2';
    const { dialog } = renderSheet({ court: { ...court, name: long } });
    expect(within(dialog).getByRole('button', { name: `Book ${long}, 7–8 PM` })).toBeVisible();
    expect(detailRows(dialog)[1]).toEqual(['Court', long]);
  });

  it('is busy while sending, and blocked while the slot is gone or cooling down', () => {
    const { dialog } = renderSheet({ submitting: true });
    const book = within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' });
    // Busy, not disabled: the button keeps focus while it spins (Button: aria-disabled), and
    // "Booking…" is said in a live region that was already in the page (raters A4, 22 Dec 2026).
    expect(book).toHaveAttribute('aria-disabled', 'true');
    expect(book).toHaveAttribute('aria-busy', 'true');
    expect(within(dialog).getByText('Booking…')).toHaveAttribute('role', 'status');
  });

  it('blocks the button while a 429 cools down', () => {
    const { dialog } = renderSheet({ coolingDown: true });
    expect(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' })).toBeDisabled();
  });

  it('says why the time can no longer be booked', () => {
    const { dialog } = renderSheet({ unavailableText: 'Someone just booked this court.' });
    expect(within(dialog).getByText('Someone just booked this court.')).toHaveAttribute(
      'role',
      'status',
    );
    expect(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' })).toBeDisabled();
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
    expect(within(dialog).queryByText(/Cancel until/)).toBeNull();
  });

  it('has no axe violations, and every Change name starts with its visible word', async () => {
    const { dialog } = renderSheet({ onChange: vi.fn() });
    expect(await axeViolations(dialog)).toEqual([]);
    for (const button of within(dialog).getAllByRole('button', { name: /^Change/ })) {
      expect(labelInNameMismatch(button)).toBeNull();
    }
  });
});
