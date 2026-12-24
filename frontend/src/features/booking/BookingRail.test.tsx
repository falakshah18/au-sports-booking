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
  player_count: 1,
  cancellation_reason: null,
  cancelled_at: null,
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
  const section = screen.getByRole('region', { name: 'What the times mean' });
  return { section, items: within(section).getAllByRole('listitem') };
}

describe('SlotLegend (what the times mean)', () => {
  it('draws every word in the key dark enough to read (4.5:1): no faint "Over"', () => {
    // axe checks the key's words even though the mini cells are hidden from screen readers. The
    // board's past cells may stay faint (they are aria-disabled), the key's "Over" may not.
    render(<SlotLegend />);
    const swatches = legendList().items.map((li) => li.querySelector('[data-swatch]'));
    for (const swatch of swatches) expect(swatch?.className).not.toMatch(/\btext-dim-day\b/);
  });

  it('has a "What the times mean" heading and one mini cell and meaning per SLOT_KEY entry', () => {
    render(<SlotLegend />);
    expect(screen.getByRole('heading', { name: 'What the times mean' })).toBeInTheDocument();
    const { items } = legendList();
    expect(items).toHaveLength(SLOT_KEY.length);
    // The mini cells say the word drawn in the board's cells ("Limit" for "Limit reached").
    expect(items.map((li) => li.querySelector('[data-swatch]')?.textContent)).toEqual([
      'Available',
      'Yours',
      'Booked',
      'Closed',
      'Limit',
      'Over',
    ]);
    expect(items.map((li) => li.lastElementChild?.textContent)).toEqual([
      'Book it for the whole hour',
      'You booked it',
      'Someone else has it',
      'Closed by the Sports Office, with the reason',
      "You've used that day's bookings for the sport",
      'The time has passed',
    ]);
  });

  it('a screen reader hears each word with its meaning, not the meanings alone', () => {
    // The mini cells are hidden from screen readers (they are pictures of cells), so each item
    // says the cell's word in text: "Avl: Book it for the whole hour".
    render(<SlotLegend />);
    const { items } = legendList();
    const heard = items.map((li) =>
      [...li.childNodes]
        .filter((node) => !(node instanceof Element && node.getAttribute('aria-hidden') === 'true'))
        .map((node) => node.textContent)
        .join(''),
    );
    expect(heard).toEqual([
      'Available: Book it for the whole hour',
      'Yours: You booked it',
      'Booked: Someone else has it',
      'Closed: Closed by the Sports Office, with the reason',
      "Limit reached: You've used that day's bookings for the sport",
      'Over: The time has passed',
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
        expect(button).toHaveClass(cls);
        // The one exception: the key's "Over" is drawn in the readable dim grey, not the faint one.
        if (display === 'past' && cls === 'text-dim-day') expect(swatch).toHaveClass('text-dim');
        else expect(swatch).toHaveClass(cls);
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

  it('shows your bookings and what the times mean, not "Good to know"', () => {
    renderRail();
    const rail = screen.getByRole('complementary', { name: 'Your day and the colour key' });
    expect(within(rail).getByRole('heading', { name: 'Your bookings today' })).toBeInTheDocument();
    expect(within(rail).getByRole('heading', { name: 'What the times mean' })).toBeInTheDocument();
    expect(rail).not.toHaveTextContent(/Good to know/i);
    expect(rail).not.toHaveTextContent(/Colour key/i);
    expect(
      within(rail).getByText(
        'Nothing booked yet. Pick an available time on the board to book a court.',
      ),
    ).toBeInTheDocument();
  });

  it('lists a booking as the whole court with Invite friends and Cancel', () => {
    renderRail([booking]);
    // The court name is kept on one line ("Court" / "2" split at 130% text: raters, 22 Dec 2026).
    const line = screen.getByText(
      (_, element) =>
        element?.tagName === 'P' && element.textContent === '5:00 – 6:00 PM · Court 2',
    );
    expect(within(line).getByText('Court 2')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('Badminton · Whole court')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+ of \d+|spots? left|players?/i);
  });

  it('keeps Invite friends while the booking has started but is still in progress', () => {
    renderWithProviders(
      <BookingRail
        bookings={[booking]}
        loading={false}
        settings={SETTINGS}
        serverNow={Date.parse('2026-12-11T17:30:00+05:30')}
      />,
      { session: makeSession(makeMe()) },
    );
    expect(screen.getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
  });

  it.each([
    ['before the start', '2026-12-11T16:59:00+05:30', true],
    ['exactly at the start', '2026-12-11T17:00:00+05:30', true],
    ['just before the end', '2026-12-11T17:59:59+05:30', true],
    ['exactly at the end', '2026-12-11T18:00:00+05:30', false],
    ['after the end', '2026-12-11T18:30:00+05:30', false],
  ])('shows Invite friends %s only while the booking is not over', (_label, now, visible) => {
    renderWithProviders(
      <BookingRail
        bookings={[booking]}
        loading={false}
        settings={SETTINGS}
        serverNow={Date.parse(now)}
      />,
      { session: makeSession(makeMe()) },
    );
    const invite = screen.queryByRole('button', { name: 'Invite friends' });
    if (visible) expect(invite).toBeInTheDocument();
    else expect(invite).not.toBeInTheDocument();
  });

  it('keeps Invite friends when the server clock is unknown', () => {
    renderWithProviders(
      <BookingRail
        bookings={[booking]}
        loading={false}
        settings={SETTINGS}
        serverNow={undefined}
      />,
      { session: makeSession(makeMe()) },
    );
    expect(screen.getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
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
  it('says the whole court is yours and offers Invite friends as the main action', async () => {
    const onDone = vi.fn();
    renderWithProviders(<BookingSuccess booking={booking} today="2026-12-11" onDone={onDone} />, {
      session: makeSession(makeMe()),
    });
    expect(screen.getByRole('heading', { name: "You're in!" })).toHaveFocus();
    expect(screen.getByText('Badminton, Court 2')).toBeInTheDocument();
    expect(screen.getByText('Today, Friday 11 Dec')).toBeInTheDocument();
    expect(screen.getByText('5:00 – 6:00 PM')).toBeInTheDocument();
    expect(screen.getByText('The whole court is yours.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite friends' })).toBeInTheDocument();
    expect(screen.queryByText('Playing with friends?')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/spot|\d+ of \d+|players?/i);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
