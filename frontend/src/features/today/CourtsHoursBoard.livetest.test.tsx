import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RosterCourt, RosterSlot } from '@/lib/api/types';
import { CourtsHoursBoard } from './CourtsHoursBoard';

/* Today board, live test of #354 (23 Dec 2026, staff-13). */
const at = (hhmm: string) => `2026-12-15T${hhmm}:00+05:30`;

function slot(start: string, end: string): RosterSlot {
  return {
    start: at(start),
    end: at(end),
    capacity: 1,
    booked_count: 0,
    spots_left: 1,
    block_reason: null,
    is_now: false,
    is_past: false,
    outside_hours: false,
    players: [],
  };
}

const court: RosterCourt = {
  venue_id: 3,
  venue_name: 'Court 3',
  sport_id: 1,
  sport_name: 'Badminton',
  capacity: 1,
  is_active: true,
  slots: [slot('19:00', '20:00'), slot('20:00', '21:00')],
};

describe('CourtsHoursBoard: wide hour columns (few hours left, a wide screen)', () => {
  it('centres each capped cell in its column, under the centred hour label', () => {
    render(
      <CourtsHoursBoard
        courts={[court]}
        columns={court.slots.map(({ start, end }) => ({ start, end }))}
        nowStart={null}
        nowMs={Date.parse(at('18:20'))}
        selected={null}
        onSelect={() => {}}
      />,
    );
    const cell = screen.getByRole('button', { name: /^Badminton Court 3, 7 PM/ });
    expect(cell).toHaveClass('max-w-40', 'w-full', 'mx-auto');
    expect(screen.getByRole('columnheader', { name: /7 PM/ })).toHaveClass('text-center');
  });
});
