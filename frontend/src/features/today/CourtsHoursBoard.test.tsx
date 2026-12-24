import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { labelInNameMismatch } from '@/test/a11y';
import { BoardKey, CourtsHoursBoard } from './CourtsHoursBoard';

const at = (hhmm: string) => `2026-12-15T${hhmm}:00+05:30`;

function slot(start: string, end: string, blockReason: string | null): RosterSlot {
  return {
    start: at(start),
    end: at(end),
    capacity: 1,
    booked_count: 0,
    spots_left: 1,
    block_reason: blockReason,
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
  capacity: 1,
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
  const player = (n: number): RosterPlayer => ({
    booking_id: `b${n}`,
    user_id: `u${n}`,
    full_name: `Player ${n}`,
    initials: `P${n}`,
    spot_no: 1,
    player_count: null,
    email: `player.${n}@ahduni.edu.in`,
    created_at: at('10:00'),
    booked_by_staff: false,
  });
  const booked = (start: string, end: string, extra = {}) => ({
    ...slot(start, end, null),
    booked_count: 1,
    spots_left: 0,
    players: [player(1)],
    ...extra,
  });
  const cells: RosterSlot[] = [
    slot('16:00', '16:30', 'Practice'),
    slot('16:30', '17:00', null),
    booked('17:00', '17:30'),
    booked('17:30', '18:00', { outside_hours: true }),
  ];

  it('closed, free, booked and outside-hours cells', () => {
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

describe('CourtsHoursBoard in the AU Native look (21 Dec): free cells are white', () => {
  const upcoming = (start: string, end: string, extra: Partial<RosterSlot> = {}): RosterSlot => ({
    ...slot(start, end, null),
    is_past: false,
    ...extra,
  });
  const cells: RosterSlot[] = [
    upcoming('16:00', '17:00'),
    upcoming('17:00', '18:00', { block_reason: 'Practice' }),
  ];

  function renderBoard(selected: { venueId: number; start: string } | null = null) {
    render(
      <CourtsHoursBoard
        courts={[{ ...court, slots: cells }]}
        columns={cells.map(({ start, end }) => ({ start, end }))}
        nowStart={null}
        nowMs={Date.parse(at('15:20'))}
        selected={selected}
        onSelect={() => {}}
      />,
    );
  }

  it('an available cell is white with a firm border and says Avl, never green', () => {
    renderBoard();
    const free = screen.getByRole('button', { name: 'Badminton Court 3, 4 PM: Avl' });
    expect(free).toHaveTextContent(/^Avl$/);
    expect(free).toHaveClass('bg-white', 'text-ink');
    expect(free.className).not.toMatch(/green/);
  });

  it('a closed cell stays dashed grey with the word Closed', () => {
    renderBoard();
    const closed = screen.getByRole('button', {
      name: 'Badminton Court 3, 5 PM: Closed, Practice',
    });
    expect(closed).toHaveClass('border-dashed', 'bg-blocked');
    expect(closed).toHaveTextContent(/^Closed$/);
  });

  it('the selected cell gets the AU Red border and says so to screen readers', () => {
    renderBoard({ venueId: 3, start: at('16:00') });
    const free = screen.getByRole('button', { name: 'Badminton Court 3, 4 PM: Avl' });
    expect(free).toHaveAttribute('aria-pressed', 'true');
    expect(free).toHaveClass('border-au-red');
  });

  it('the colour key matches: Available is a white swatch', () => {
    render(<BoardKey />);
    const key = screen.getByRole('list', { name: 'Key' });
    const free = within(key).getByText('Available — students can book').closest('li')!;
    expect(free.querySelector('[class*="bg-white"]')).not.toBeNull();
    expect(key.innerHTML).not.toMatch(/green/);
  });
});

/* Raters 22 Dec 2026 (admin tablet T02, desktop D1/D2/D5, a11y A5/A7). */
describe('CourtsHoursBoard — rater fixes', () => {
  const longName = (n: number): RosterPlayer => ({
    booking_id: `b${n}`,
    user_id: `u${n}`,
    full_name: 'Venkatanarasimharajuvaripeta Subrahmanyam',
    initials: 'VS',
    spot_no: 1,
    player_count: 1,
    email: `long.${n}@ahduni.edu.in`,
    created_at: at('10:00'),
    booked_by_staff: false,
  });
  const cells: RosterSlot[] = [
    { ...slot('16:00', '17:00', null), is_past: false },
    {
      ...slot('17:00', '18:00', null),
      is_past: false,
      booked_count: 1,
      spots_left: 0,
      players: [longName(1)],
    },
  ];
  const columns = cells.map(({ start, end }) => ({ start, end }));

  function renderBoard(selected: { venueId: number; start: string } | null = null) {
    return render(
      <CourtsHoursBoard
        courts={[{ ...court, slots: cells }]}
        columns={columns}
        nowStart={at('16:00')}
        nowMs={Date.parse(at('16:20'))}
        selected={selected}
        onSelect={() => {}}
      />,
    );
  }

  it('the scroller is positioned, so the "Now" pill\'s sr-only words never widen the page', () => {
    renderBoard();
    const table = screen.getByRole('table');
    expect(table.parentElement).toHaveClass('relative', 'overflow-x-auto');
  });

  it('court names stay on screen when the board scrolls sideways (sticky row headers)', () => {
    renderBoard();
    const rowHeader = screen.getByRole('rowheader', { name: 'Court 3' });
    expect(rowHeader).toHaveClass('sticky', 'left-0', 'bg-white');
    const corner = screen.getByRole('columnheader', { name: 'Court' });
    expect(corner).toHaveClass('sticky', 'left-0');
  });

  it('a long name is cut with an ellipsis in a capped cell, the whole name in a tooltip', () => {
    renderBoard();
    const cell = screen.getByRole('button', { name: /5 PM/ });
    expect(cell).toHaveClass('max-w-40');
    const name = within(cell).getByText(/Venkatanarasimharajuvaripeta/);
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', 'Venkatanarasimharajuvaripeta Subrahmanyam');
  });

  it('the selected cell is scrolled into view when it is picked (side panel, search)', () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { rerender } = renderBoard();
    expect(scrolled).not.toHaveBeenCalled();
    rerender(
      <CourtsHoursBoard
        courts={[{ ...court, slots: cells }]}
        columns={columns}
        nowStart={at('16:00')}
        nowMs={Date.parse(at('16:20'))}
        selected={{ venueId: 3, start: at('17:00') }}
        onSelect={() => {}}
      />,
    );
    expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ inline: 'nearest' }));
  });

  it('forced colours: free, booked and selected cells keep a cue of their own', () => {
    renderBoard({ venueId: 3, start: at('16:00') });
    const selected = screen.getByRole('button', { name: /4 PM/ });
    expect(selected.className).toMatch(/forced-colors:border-\[Highlight\]/);
    const booked = screen.getByRole('button', { name: /5 PM/ });
    expect(booked.className).toMatch(
      /forced-colors:border-dashed|forced-colors:border-\[GrayText\]/,
    );
  });
});
