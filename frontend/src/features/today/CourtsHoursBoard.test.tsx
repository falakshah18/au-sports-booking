import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { labelInNameMismatch } from '@/test/a11y';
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
    const cell = screen.getByRole('button', { name: /5 PM: Closed, Practice$/ });
    expect(cell.className).not.toMatch(/\bopacity-/);
  });
});

describe('CourtsHoursBoard: every cell says what it shows (WCAG 2.5.3, #92)', () => {
  const player = (n: number, status: RosterPlayer['status'] = 'CONFIRMED'): RosterPlayer => ({
    booking_id: `b${n}`,
    user_id: `u${n}`,
    full_name: `Player ${n}`,
    initials: `P${n}`,
    spot_no: n,
    no_show_by_name: null,
    email: `player.${n}@ahduni.edu.in`,
    program: { id: 1, name: 'BTech' },
    admission_year: 2024,
    graduation_year: 2028,
    status,
    no_show_at: null,
    created_at: at('10:00'),
  });
  const booked = (start: string, end: string, players: RosterPlayer[], extra = {}) => ({
    ...slot(start, end, null),
    booked_count: players.length,
    spots_left: 4 - players.length,
    players,
    ...extra,
  });
  const cells: RosterSlot[] = [
    slot('16:00', '16:30', 'Practice'),
    slot('16:30', '17:00', null),
    booked('17:00', '17:30', [player(1), player(2, 'NO_SHOW')]),
    booked('17:30', '18:00', [player(1), player(2), player(3), player(4)]),
    booked('18:00', '18:30', [player(1)], { outside_hours: true }),
  ];

  it('closed, empty, part-booked with a no-show, full and outside-hours cells', () => {
    const board = { ...court, slots: cells };
    render(
      <CourtsHoursBoard
        courts={[board]}
        columns={cells.map(({ start, end }) => ({ start, end }))}
        nowStart={at('17:00')}
        nowMs={Date.parse(at('17:10'))}
        selected={null}
        onSelect={() => {}}
      />,
    );
    const buttons = screen.getAllByRole('button', { name: /^Badminton Court 3, / });
    expect(buttons).toHaveLength(cells.length);
    expect(buttons.map(labelInNameMismatch)).toEqual(cells.map(() => null));
  });
});
