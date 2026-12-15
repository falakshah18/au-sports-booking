import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RosterCourt, RosterSlot } from '@/lib/api/types';
import { CourtsHoursBoard } from './CourtsHoursBoard';

const at = (hhmm: string) => `2026-12-15T${hhmm}:00+05:30`;

function slot(start: string, end: string, blockReason: string | null): RosterSlot {
  return {
    start: at(start),
    end: at(end),
    capacity: 4,
    booked_count: 0,
    spots_left: 4,
    no_show_count: 0,
    block_reason: blockReason,
    no_show_allowed_from: at(start),
    is_now: false,
    is_past: true,
    outside_hours: false,
    players: [],
  };
}

const court: RosterCourt = {
  venue_id: 3,
  venue_name: 'Court 3',
  sport_id: 1,
  sport_name: 'Badminton',
  capacity: 4,
  is_active: true,
  slots: [slot('17:00', '17:30', 'Practice'), slot('17:30', '18:00', null)],
};

describe('CourtsHoursBoard: a closed cell in a past column', () => {
  it('is not faded: "Closed" keeps its contrast (axe color-contrast, WCAG 1.4.3)', () => {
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
    // Faded to 70 % the 12 px slate "Closed" on the blocked fill measured 2.83:1 in Chromium.
    const cell = screen.getByRole('button', { name: /5 PM: closed, Practice$/ });
    expect(cell.className).not.toMatch(/\bopacity-/);
  });
});
