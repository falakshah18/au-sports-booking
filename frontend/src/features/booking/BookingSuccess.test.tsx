import { screen, within } from '@testing-library/react';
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
    [1, 2, 'The whole court is yours. You can book 1 more today.'],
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
