import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MAX_COMPANIONS, type CourtSlots, type Slot } from '@/lib/api/types';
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

  it('a sport with no photo and no known place: no picture and no Where row', () => {
    const { dialog } = renderSheet({ sportName: 'Archery' });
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
    // The box starts at 0 (just you), so the booking can be sent straight away.
    expect(within(dialog).getByLabelText('How many people are coming with you?')).toHaveValue('0');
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
    expect(book).toBeEnabled();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    expect(input).toHaveValue('2');
    // No range or party-size sentence under the stepper (24 Dec 2026).
    expect(within(dialog).queryByText(/whole number|Total party size/)).toBeNull();
    await user.click(book);
    expect(onConfirm).toHaveBeenCalledWith(2);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // One action: no "Not now" (Close and Escape do that).
    expect(within(dialog).queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('books for just you (0) without touching the stepper', async () => {
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' }));
    expect(onConfirm).toHaveBeenCalledWith(0);
  });

  it('supports + / - stepper and typing any non-negative whole number for any sport (#348)', async () => {
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const minus = within(dialog).getByRole('button', { name: 'Fewer people' });
    const plus = within(dialog).getByRole('button', { name: 'More people' });
    expect(input).toHaveValue('0');
    expect(minus).toBeDisabled();
    expect(plus).toBeEnabled();
    await user.click(plus);
    expect(input).toHaveValue('1');
    expect(minus).toBeEnabled();
    // The count reaches screen readers even though no sentence is drawn under the box.
    expect(within(dialog).getByText('1 person coming with you.')).toHaveClass('sr-only');
    await user.click(minus);
    expect(input).toHaveValue('0');
    expect(minus).toBeDisabled();
    expect(within(dialog).getByText('Just you.')).toHaveClass('sr-only');
    // Clearing the box still leaves a whole number (0), never an empty/invalid state.
    await user.clear(input);
    expect(input).toHaveValue('0');
    await user.type(input, '25');
    expect(input).toHaveValue('25');
    await user.click(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' }));
    expect(onConfirm).toHaveBeenCalledWith(25);
  });

  it('counts every tap in a rapid burst, not the stale render value', () => {
    const { dialog } = renderSheet();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const minus = within(dialog).getByRole('button', { name: 'Fewer people' });
    const plus = within(dialog).getByRole('button', { name: 'More people' });

    // Three taps delivered before React renders again, as a fast triple-tap does.
    act(() => {
      plus.click();
      plus.click();
      plus.click();
    });
    expect(input).toHaveValue('3');
    expect(within(dialog).getByText('3 people coming with you.')).toHaveClass('sr-only');

    // A burst of - goes back down and stops at 0.
    act(() => {
      minus.click();
      minus.click();
    });
    expect(input).toHaveValue('1');
    act(() => {
      minus.click();
      minus.click();
    });
    expect(input).toHaveValue('0');
    expect(minus).toBeDisabled();
    expect(within(dialog).getByText('Just you.')).toBeInTheDocument();
  });

  it('clamps a rapid burst of + at the storage limit', () => {
    const { dialog } = renderSheet();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const plus = within(dialog).getByRole('button', { name: 'More people' });
    fireEvent.change(input, { target: { value: String(MAX_COMPANIONS - 1) } });
    act(() => {
      plus.click();
      plus.click();
      plus.click();
    });
    expect(input).toHaveValue(String(MAX_COMPANIONS));
  });

  it('keeps only a whole number in the box: no decimals, signs or letters', async () => {
    const { dialog } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    fireEvent.change(input, { target: { value: '1.5' } });
    expect(input).toHaveValue('0');
    await user.type(input, '12');
    expect(input).toHaveValue('12');
    fireEvent.change(input, { target: { value: '-3' } });
    fireEvent.change(input, { target: { value: '3e2' } });
    expect(input).toHaveValue('12');
  });

  /*
   * F-09 (cross-browser QA, 25 Dec 2026): the box took up to 2,147,483,646 (the stored column's
   * bound), so a party of two billion could be recorded. 50 people with you, the server's cap too.
   */
  it('caps a typed count at 50 people, the same cap as the server (F-09)', async () => {
    expect(MAX_COMPANIONS).toBe(50);
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const book = within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' });
    await user.clear(input);
    await user.type(input, '51');
    expect(input).toHaveValue('50');
    for (const huge of ['2147483646', '2147483647', '99999999999999999999999']) {
      fireEvent.change(input, { target: { value: huge } });
      expect(input).toHaveValue('50');
    }
    // No huge number, and no range sentence, anywhere in the sheet.
    expect(dialog).not.toHaveTextContent(/2,14|2147|whole number|Total party size/);
    expect(within(dialog).getByText('50 people coming with you.')).toHaveClass('sr-only');
    expect(book).toBeEnabled();
    await user.click(book);
    expect(onConfirm).toHaveBeenCalledWith(50);
  });

  it('normalises empty, zero and leading-zero input to 0', async () => {
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    await user.clear(input);
    expect(input).toHaveValue('0');
    fireEvent.change(input, { target: { value: '000' } });
    expect(input).toHaveValue('0');
    fireEvent.change(input, { target: { value: '00012' } });
    expect(input).toHaveValue('12');
    fireEvent.change(input, { target: { value: '0' } });
    await user.click(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' }));
    expect(onConfirm).toHaveBeenLastCalledWith(0);
  });

  it('keeps the previous count when a pasted value has a letter or other non-digit', async () => {
    const { dialog } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    await user.type(input, '7');
    expect(input).toHaveValue('7');
    for (const bad of ['8a', 'a8', ' ', '8,0', '0x10', 'Infinity', 'NaN']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(input).toHaveValue('7');
    }
  });

  it('disables + at the storage limit and sends the maximum unchanged', async () => {
    const { dialog, onConfirm } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const plus = within(dialog).getByRole('button', { name: 'More people' });
    fireEvent.change(input, { target: { value: String(MAX_COMPANIONS) } });
    expect(input).toHaveValue(String(MAX_COMPANIONS));
    expect(plus).toBeDisabled();
    await user.click(plus);
    expect(input).toHaveValue(String(MAX_COMPANIONS));
    await user.click(within(dialog).getByRole('button', { name: 'Book Court 3, 7–8 PM' }));
    expect(onConfirm).toHaveBeenCalledWith(MAX_COMPANIONS);
  });

  it('announces the count to screen readers, with the right singular and plural', async () => {
    const { dialog } = renderSheet();
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const status = within(dialog).getByText('Just you.');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveClass('sr-only');
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    expect(within(dialog).getByText('1 person coming with you.')).toHaveAttribute('role', 'status');
    await user.click(within(dialog).getByRole('button', { name: 'More people' }));
    expect(within(dialog).getByText('2 people coming with you.')).toBeInTheDocument();
    expect(input).toHaveValue('2');
  });

  it('shows no visible validation or total-party-size sentence', () => {
    const { dialog } = renderSheet();
    expect(dialog).not.toHaveTextContent(/whole number from 0|Total party size/);
    // The helper line is the only sentence under the box, and it is not a live error. It says
    // the cap in plain words (F-09), so the box stopping at 50 is no surprise.
    expect(
      within(dialog).getByText('Enter 0 if playing alone, or a tentative number up to 50.'),
    ).toBeInTheDocument();
  });

  /*
   * F-10 (cross-browser QA, 25 Dec 2026): the box showed focus only as a darker border
   * (`focus:outline-none focus:border-ink`); every other control has the app's focus ring
   * (`:focus-visible` in styles/index.css). It must not opt out of it.
   */
  it('the group-size box keeps the focus ring every other control has (F-10)', () => {
    const { dialog } = renderSheet();
    const input = within(dialog).getByLabelText('How many people are coming with you?');
    const classes = input.className.split(/\s+/);
    expect(classes.filter((c) => /outline-(none|hidden|0)\b/.test(c))).toEqual([]);
    expect(classes.filter((c) => /^focus(-visible)?:ring-0$/.test(c))).toEqual([]);
    // The same steppers beside it keep it too.
    for (const name of ['Fewer people', 'More people']) {
      const button = within(dialog).getByRole('button', { name });
      expect(button.className).not.toMatch(/outline-(none|hidden|0)\b/);
    }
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
