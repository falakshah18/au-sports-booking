import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SLOT_KEY, SLOT_STYLES, SlotButton } from '@/components/ui';
import type { Booking } from '@/lib/api/types';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import { BookingRail, SlotLegend } from './BookingRail';
import { BookingSuccess } from './BookingSuccess';

const SETTINGS = makeMe().settings;

const booking: Booking = {
  id: 'b-1',
  user_id: 'u-test',
  venue_id: 2,
  sport_id: 1,
  booking_date: '2026-12-11',
  start_time: '2026-12-11T17:00:00+05:30',
  end_time: '2026-12-11T18:00:00+05:30',
  status: 'CONFIRMED',
  spot_no: 1,
  cancellation_reason: null,
  created_at: '2026-12-11T09:00:00+05:30',
  cancel_until: '2026-12-11T16:30:00+05:30',
  undo_until: null,
  can_cancel: true,
  booked_count: 1,
  capacity: 1,
  venue_name: 'Court 2',
  sport_name: 'Badminton',
};

function legendList() {
  const section = screen.getByRole('region', { name: 'Colour key' });
  return { section, items: within(section).getAllByRole('listitem') };
}

describe('SlotLegend (colour key)', () => {
  it('has a "Colour key" heading and one list item per SLOT_KEY entry, in order', () => {
    render(<SlotLegend />);
    expect(screen.getByRole('heading', { name: 'Colour key' })).toBeInTheDocument();
    const { items } = legendList();
    expect(items).toHaveLength(SLOT_KEY.length);
    expect(items.map((li) => li.textContent)).toEqual([
      'Free — tap to book the whole court',
      'Yours — you booked it',
      'Booked — someone else has it',
      'Closed — by the sports office (reason shown)',
      "Limit reached — you've used today's bookings",
      'Over — the time has passed',
    ]);
  });

  it.each(SLOT_KEY.map((k) => [k.display, k] as const))(
    'the %s swatch carries the same classes as that SlotButton state',
    (display) => {
      const stateFor = {
        open: 'open',
        mine: 'mine',
        full: 'full',
        blocked: 'blocked',
        limit: 'limit',
        past: 'past',
      } as const;
      render(
        <>
          <SlotLegend />
          <SlotButton state={stateFor[display as keyof typeof stateFor]} time="2:00 PM" />
        </>,
      );
      const swatch = document.querySelector(`[data-swatch="${display}"]`);
      expect(swatch).not.toBeNull();
      expect(swatch).toHaveAttribute('aria-hidden', 'true');
      const button = screen.getByRole('button');
      expect(button).toHaveAttribute('data-state', display);
      for (const cls of SLOT_STYLES[display].split(' ')) {
        expect(swatch).toHaveClass(cls);
        expect(button).toHaveClass(cls);
      }
    },
  );

  it('never mentions spots or counts', () => {
    render(<SlotLegend />);
    expect(legendList().section.textContent).not.toMatch(/spot|\d/i);
  });
});

describe('BookingRail (desktop)', () => {
  function renderRail(bookings: Booking[] = []) {
    return renderWithProviders(
      <BookingRail
        bookings={bookings}
        loading={false}
        settings={SETTINGS}
        serverNow={Date.parse('2026-12-11T14:20:00+05:30')}
      />,
      { session: makeSession(makeMe()) },
    );
  }

  it('shows your bookings and the colour key, not "Good to know" or "What the times mean"', () => {
    renderRail();
    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    expect(within(rail).getByRole('heading', { name: 'Your bookings today' })).toBeInTheDocument();
    expect(within(rail).getByRole('heading', { name: 'Colour key' })).toBeInTheDocument();
    expect(rail).not.toHaveTextContent(/Good to know/i);
    expect(rail).not.toHaveTextContent(/What the times mean/i);
    expect(
      within(rail).getByText('Nothing booked yet. Pick a free time on the board to book a court.'),
    ).toBeInTheDocument();
  });

  it('lists a booking as the whole court with Invite friends and Cancel', () => {
    renderRail([booking]);
    expect(screen.getByText('5:00 – 6:00 PM · Court 2')).toBeInTheDocument();
    expect(screen.getByText('Badminton · Whole court')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+ of \d+|spots? left|players?/i);
  });

  it('hides Invite friends once the booking has ended', () => {
    renderWithProviders(
      <BookingRail
        bookings={[booking]}
        loading={false}
        settings={SETTINGS}
        serverNow={Date.parse('2026-12-11T18:00:00+05:30')}
      />,
      { session: makeSession(makeMe()) },
    );
    expect(screen.queryByRole('button', { name: 'Invite friends' })).not.toBeInTheDocument();
  });
});

describe('BookingSuccess ("You\'re in!")', () => {
  it('says the whole court is yours and offers Invite friends under "Playing with friends?"', async () => {
    const onDone = vi.fn();
    renderWithProviders(<BookingSuccess booking={booking} today="2026-12-11" onDone={onDone} />, {
      session: makeSession(makeMe()),
    });
    expect(screen.getByRole('heading', { name: "You're in!" })).toHaveFocus();
    expect(screen.getByText('Badminton · Court 2')).toBeInTheDocument();
    expect(screen.getByText('Today, 5:00 – 6:00 PM')).toBeInTheDocument();
    expect(screen.getByText('The whole court is yours')).toBeInTheDocument();
    const invite = screen.getByRole('region', { name: 'Playing with friends?' });
    expect(within(invite).getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(invite).toHaveTextContent("They don't need to book anything.");
    expect(document.body.textContent).not.toMatch(/spot|\d+ of \d+|players?/i);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
