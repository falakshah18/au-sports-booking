import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { GameList } from './GameList';

const at = (hhmm: string) => `2026-12-15T${hhmm}:00+05:30`;

const player: RosterPlayer = {
  booking_id: 'b1',
  user_id: 'u1',
  full_name: 'Aisha Verma',
  initials: 'AV',
  spot_no: 1,
  player_count: null,
  email: 'aisha.verma@ahduni.edu.in',
  created_at: at('10:00'),
  booked_by_staff: false,
};

function slot(extra: Partial<RosterSlot> = {}): RosterSlot {
  return {
    start: at('16:00'),
    end: at('17:00'),
    capacity: 1,
    booked_count: 0,
    spots_left: 1,
    block_reason: null,
    is_now: false,
    is_past: false,
    outside_hours: false,
    players: [],
    ...extra,
  };
}

function court(venueId: number, name: string, s: RosterSlot): RosterCourt {
  return {
    venue_id: venueId,
    venue_name: name,
    sport_id: 1,
    sport_name: 'Badminton',
    capacity: 1,
    is_active: true,
    slots: [s],
  };
}

const COURTS = [
  court(1, 'Court 1', slot({ booked_count: 1, spots_left: 0, players: [player] })),
  court(2, 'Court 2', slot()),
  court(3, 'Court 3', slot({ block_reason: 'Practice' })),
];

function renderList(onSelect = vi.fn(), courts = COURTS) {
  render(
    <GameList
      courts={courts}
      columns={[{ start: at('16:00'), end: at('17:00') }]}
      showHourHeadings={false}
      emptyText="No games right now"
      onSelect={onSelect}
    />,
  );
  return onSelect;
}

const card = (name: string) => screen.getByText(name).closest('li')!;

describe('GameList (Today on phones, AU Native 21 Dec)', () => {
  it('an available row is white with the word Available, not green', () => {
    renderList();
    const button = within(card('Badminton · Court 2')).getByRole('button');
    expect(button).toHaveTextContent(/Available/);
    expect(button).toHaveClass('bg-white');
    expect(button.className).not.toMatch(/green/);
    expect(card('Badminton · Court 2').innerHTML).not.toMatch(/green/);
  });

  it('a booked row is white too, and names the booker', () => {
    renderList();
    const button = within(card('Badminton · Court 1')).getByRole('button');
    expect(button).toHaveTextContent('Booked by Aisha Verma');
    expect(button).toHaveClass('bg-white');
  });

  it('a closed row is not a button and says why, in words', () => {
    renderList();
    const closed = card('Badminton · Court 3');
    expect(within(closed).queryByRole('button')).not.toBeInTheDocument();
    expect(closed).toHaveTextContent('Closed · practice');
    expect(closed).toHaveClass('border-dashed');
  });

  it('tapping a row opens that court at that hour', async () => {
    const onSelect = renderList();
    await userEvent.click(within(card('Badminton · Court 2')).getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith({ venueId: 2, start: at('16:00') });
  });

  it('marks a staff booking "Staff", in words', () => {
    renderList(vi.fn(), [
      court(
        1,
        'Court 1',
        slot({ booked_count: 1, players: [{ ...player, booked_by_staff: true }] }),
      ),
    ]);
    expect(within(card('Badminton · Court 1')).getByText('Staff')).toBeInTheDocument();
  });

  it('shows the empty text when there is no hour to list', () => {
    render(
      <GameList
        courts={COURTS}
        columns={[]}
        showHourHeadings={false}
        emptyText="No games right now"
        onSelect={() => {}}
      />,
    );
    expect(screen.getByText('No games right now')).toBeInTheDocument();
  });

  it('keeps a hostile booker name as text', () => {
    const name = '<img src=x onerror=alert(1)>';
    renderList(vi.fn(), [
      court(1, 'Court 1', slot({ booked_count: 1, players: [{ ...player, full_name: name }] })),
    ]);
    expect(screen.getByText(`Booked by ${name}`)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});
