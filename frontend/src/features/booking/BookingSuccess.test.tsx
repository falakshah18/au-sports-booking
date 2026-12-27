import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Booking } from '@/lib/api/types';
import { axeViolations } from '@/test/a11y';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import { BookingSuccess, type BookingSuccessProps } from './BookingSuccess';

const booking: Booking = {
  id: 'b-19',
  user_id: 'u-test',
  venue_id: 3,
  sport_id: 1,
  booking_date: '2026-12-19',
  start_time: '2026-12-19T19:00:00+05:30',
  end_time: '2026-12-19T20:00:00+05:30',
  status: 'CONFIRMED',
  spot_no: 1,
  player_count: 1,
  cancellation_reason: null,
  cancelled_at: null,
  created_at: '2026-12-19T14:20:00+05:30',
  cancel_until: '2026-12-19T18:30:00+05:30',
  undo_until: '2026-12-19T14:23:00+05:30',
  can_cancel: true,
  booked_count: 1,
  capacity: 1,
  venue_name: 'Court 3',
  sport_name: 'Badminton',
};

function renderSuccess(props: Partial<BookingSuccessProps> = {}) {
  const onDone = vi.fn();
  const { container } = renderWithProviders(
    <BookingSuccess booking={booking} today="2026-12-19" onDone={onDone} {...props} />,
    { session: makeSession(makeMe()) },
  );
  return { onDone, container };
}

function detailRows(container: HTMLElement) {
  return [...container.querySelectorAll('dl > div')].map((row) => [
    row.querySelector('dt')?.textContent,
    row.querySelector('dd')?.textContent,
  ]);
}

afterEach(() => vi.restoreAllMocks());

describe('BookingSuccess (AU Native, SPEC §4.7)', () => {
  it('shows the University\'s photo with its caption, "Booked" and focuses "You\'re in!"', () => {
    const { container } = renderSuccess();
    const img = container.querySelector('figure img');
    expect(img).toHaveAttribute('alt', '');
    expect(screen.getByText('Badminton hall, University Centre, Level 1')).toBeInTheDocument();
    expect(screen.getByText('Photo: Ahmedabad University')).toBeInTheDocument();
    // The University is never "AU" in anything the student reads (owner, 22 Dec).
    expect(document.body.textContent).not.toMatch(/\bAU\b/);
    expect(screen.getByText('Booked')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: "You're in!" })).toHaveFocus();
  });

  it('lists court, day, time and where, with no Change links', () => {
    const { container } = renderSuccess();
    expect(detailRows(container)).toEqual([
      ['Court', 'Badminton, Court 3'],
      ['Day', 'Today, Saturday 19 Dec'],
      ['Time', '7:00 – 8:00 PM'],
      ['Where', 'University Centre, Level 1'],
      ['People', '1 (just you)'],
    ]);
    expect(screen.queryByRole('button', { name: /Change/ })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/spot|\d+ of \d+|players?/i);
  });

  it('skips the photo and Where for a sport the office added later, and still focuses the title', () => {
    const { container } = renderSuccess({ booking: { ...booking, sport_name: 'Archery' } });
    expect(container.querySelector('figure')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText(/^Photo:/)).not.toBeInTheDocument();
    expect(detailRows(container).map(([label]) => label)).toEqual([
      'Court',
      'Day',
      'Time',
      'People',
    ]);
    expect(screen.getByRole('heading', { level: 1, name: "You're in!" })).toHaveFocus();
  });

  it.each([
    [undefined, undefined, 'The whole court is yours.'],
    [null, 2, 'The whole court is yours.'],
    [0, 2, 'The whole court is yours. That was your second booking today.'],
    [0, undefined, 'The whole court is yours. That was your last booking today.'],
    // The limit is per sport (raters, 22 Dec 2026): name it.
    [1, 2, 'The whole court is yours. You can book 1 more Badminton court today.'],
  ])('remaining %s of %s → "%s"', (remainingToday, dailyLimit, line) => {
    renderSuccess({ remainingToday, dailyLimit });
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('puts Invite friends first, and no "Playing with friends?" box', () => {
    renderSuccess();
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Invite friends', 'Add to calendar', 'Done']);
    expect(screen.queryByText('Playing with friends?')).not.toBeInTheDocument();
  });

  it('Add to calendar downloads an .ics file for the booking', async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:ics';
    });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderSuccess();
    await userEvent.click(screen.getByRole('button', { name: 'Add to calendar' }));
    expect(click).toHaveBeenCalledTimes(1);
    // Never "AU", even in the name the student sees in their downloads.
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
      'ahmedabad-university-sports-booking.ics',
    );
    expect(blobs).toHaveLength(1);
    expect(blobs[0]).toBeInstanceOf(File);
    expect((blobs[0] as File).name).toBe('ahmedabad-university-sports-booking.ics');
    expect(blobs[0].type).toBe('text/calendar;charset=utf-8');
    const text = await blobs[0].text();
    expect(text).toContain('DTSTART:20261219T133000Z');
    expect(text).toContain('SUMMARY:Badminton\\, Court 3');
    expect(text).toContain('LOCATION:University Centre\\, Level 1');
  });

  it('Done calls onDone and Invite friends opens the invite sheet', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    const { onDone } = renderSuccess();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Invite friends' }));
    expect(
      within(await screen.findByRole('dialog', { name: 'Invite friends' })).getByText(
        /Send this card/,
      ),
    ).toBeInTheDocument();
  });

  it('has no axe violations', async () => {
    const { container } = renderSuccess({ remainingToday: 0, dailyLimit: 2 });
    expect(await axeViolations(container)).toEqual([]);
  });
});

/*
 * Raters, 22 Dec 2026: on a 568px phone and in landscape the actions were below the fold; the
 * Undo toast covered them for 3 minutes; Android Back left the page; "Tennis, Tennis Court".
 */
describe('BookingSuccess: short screens, Undo, Back', () => {
  it('leaves the photo out on screens under 640px tall, so the actions are on screen', () => {
    const { container } = renderSuccess();
    expect(container.querySelector('figure')).toHaveClass('[@media(max-height:640px)]:hidden');
  });

  it('offers "Undo booking" until the undo window ends, then not', () => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-19T14:20:30+05:30'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    try {
      const onUndo = vi.fn();
      renderSuccess({ undoUntil: Date.parse('2026-12-19T14:23:00+05:30'), onUndo });
      const undo = screen.getByRole('button', { name: 'Undo booking' });
      expect(undo.closest('p')).toHaveTextContent('until 2:23 PM');
      undo.click();
      expect(onUndo).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(150_000);
      });
      expect(screen.queryByRole('button', { name: 'Undo booking' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Undo for the whole window when the device clock is 5 minutes fast', () => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-19T14:25:00+05:30'), // the phone's clock, 5 min ahead of the server
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    try {
      renderSuccess({
        undoUntil: Date.parse('2026-12-19T14:23:00+05:30'),
        undoDurationMs: 180_000,
        onUndo: vi.fn(),
      });
      expect(screen.getByRole('button', { name: 'Undo booking' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(179_000);
      });
      expect(screen.getByRole('button', { name: 'Undo booking' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(screen.queryByRole('button', { name: 'Undo booking' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no Undo when the window is over or there is nothing to call', async () => {
    renderSuccess({ undoUntil: Date.now() - 1, onUndo: vi.fn() });
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Undo booking' })).not.toBeInTheDocument(),
    );
  });

  it('while the undo is sent the button is busy, not gone', () => {
    renderSuccess({ undoUntil: Date.now() + 60_000, onUndo: vi.fn(), undoing: true });
    expect(screen.getByRole('button', { name: 'Undo booking' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('Back returns to the board like Done', async () => {
    const { onDone } = renderSuccess();
    window.history.back();
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('does not repeat the sport when the court name already has it', () => {
    const { container } = renderSuccess({
      booking: { ...booking, sport_name: 'Tennis', venue_name: 'Tennis Court' },
    });
    expect(detailRows(container)).toContainEqual(['Court', 'Tennis Court']);
  });
});
