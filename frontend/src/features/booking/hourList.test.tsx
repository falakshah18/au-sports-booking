import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CourtSlots, Slot, SlotState } from '@/lib/api/types';
import {
  courtNoun,
  firstFreeHour,
  freeCount,
  hourGroups,
  hourParts,
  parseDateParam,
  stripDays,
} from './bookingUtils';
import { DayStrip } from './DayStrip';
import { HourList } from './HourList';
import { SlotsReadOnlyContext } from './slotsReadOnly';

/* AU Native day strip and time list (SPEC §4.3, §4.5), on a fixed grid. */

const at = (hh: number) => `2026-12-19T${String(hh).padStart(2, '0')}:00:00+05:30`;
const slot = (hh: number, state: SlotState, block_reason: string | null = null): Slot =>
  ({ start: at(hh), end: at(hh + 1), state, block_reason }) as Slot;
const court = (id: number, states: [number, SlotState, string?][]): CourtSlots =>
  ({
    venue_id: id,
    name: `Court ${id}`,
    slots: states.map(([hh, state, reason]) => slot(hh, state, reason ?? null)),
  }) as CourtSlots;

// 4 PM over; 5 PM full; 6 PM: yours on Court 2, Court 1 free; 7 PM every state of the table.
const COURTS: CourtSlots[] = [
  court(1, [
    [15, 'past'],
    [16, 'past'],
    [17, 'full'],
    [18, 'open'],
    [19, 'open'],
  ]),
  court(2, [
    [15, 'past'],
    [16, 'past'],
    [17, 'full'],
    [18, 'mine'],
    [19, 'last'],
  ]),
  court(3, [
    [15, 'past'],
    [16, 'past'],
    [17, 'full'],
    [18, 'full'],
    [19, 'full'],
  ]),
  court(4, [
    [15, 'past'],
    [16, 'past'],
    [17, 'full'],
    [18, 'full'],
    [19, 'blocked', 'Practice'],
  ]),
  court(5, [
    [15, 'past'],
    [16, 'past'],
    [17, 'full'],
    [18, 'full'],
    [19, 'limit'],
  ]),
];

describe('time list helpers', () => {
  it('groups the grid by hour with free counts, your court and past hours', () => {
    const groups = hourGroups(COURTS);
    expect(
      groups.map((g) => [hourParts(g.start).clock, g.free, g.mine?.name ?? null, g.past]),
    ).toEqual([
      ['3:00', 0, null, true],
      ['4:00', 0, null, true],
      ['5:00', 0, null, false],
      ['6:00', 1, 'Court 2', false],
      ['7:00', 2, null, false],
    ]);
    expect(firstFreeHour(groups)).toBe(at(18));
    expect(firstFreeHour(hourGroups([court(1, [[17, 'full']])]))).toBeNull();
    expect(freeCount(COURTS)).toBe(3);
    expect(hourParts(at(19))).toEqual({ clock: '7:00', period: 'PM' });
  });

  it('names courts by what the sport calls them', () => {
    expect(courtNoun(COURTS)).toBe('courts');
    const tables = [court(1, []), court(2, [])].map((c, i) => ({ ...c, name: `Table ${i + 1}` }));
    expect(courtNoun(tables)).toBe('tables');
    expect(courtNoun(tables, 1)).toBe('table');
    expect(courtNoun([{ ...court(1, []), name: 'Centre court' }])).toBe('court');
  });

  it('builds 7 days from today and opens only the booking window', () => {
    const days = stripDays('2026-12-19', 3);
    expect(days.map((d) => [d.label, d.dayOfMonth, d.open])).toEqual([
      ['Today', '19', true],
      ['Sun', '20', true],
      ['Mon', '21', true],
      ['Tue', '22', true],
      ['Wed', '23', false],
      ['Thu', '24', false],
      ['Fri', '25', false],
    ]);
    expect(stripDays('2026-12-31', 0)[1]).toMatchObject({ date: '2027-01-01', month: 'January' });
  });

  it('reads ?date= only inside the booking window', () => {
    const params = (date: string) => new URLSearchParams({ sport: '1', date });
    expect(parseDateParam(params('2026-12-20'), '2026-12-19', 3)).toBe('2026-12-20');
    expect(parseDateParam(params('2026-12-22'), '2026-12-19', 3)).toBe('2026-12-22');
    expect(parseDateParam(params('2026-12-23'), '2026-12-19', 3)).toBeUndefined();
    expect(parseDateParam(params('2026-12-18'), '2026-12-19', 3)).toBeUndefined();
    expect(parseDateParam(params('2026-02-30'), '2026-02-01', 30)).toBeUndefined();
    expect(parseDateParam(params('20261220'), '2026-12-19', 3)).toBeUndefined();
    expect(parseDateParam(new URLSearchParams(), '2026-12-19', 3)).toBeUndefined();
  });
});

describe('DayStrip', () => {
  it('selects open days, and days not open yet are reachable but do nothing', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <DayStrip today="2026-12-19" selected="2026-12-19" advanceDays={1} onSelect={onSelect} />,
    );
    const strip = screen.getByRole('group', { name: 'Day' });
    const days = within(strip).getAllByRole('button');
    expect(days.map((d) => d.textContent)).toEqual([
      'Today, 19 December',
      'Sun, 20 December',
      'Mon, 21 December, not open yet',
      'Tue, 22 December, not open yet',
      'Wed, 23 December, not open yet',
      'Thu, 24 December, not open yet',
      'Fri, 25 December, not open yet',
    ]);
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');
    expect(days[1]).toHaveAttribute('aria-pressed', 'false');
    expect(days[2]).toHaveAccessibleName('Mon, 21 December, not open yet');
    expect(days[2]).toHaveAttribute('aria-disabled', 'true');

    await user.click(days[2]);
    await user.click(days[0]); // already selected
    expect(onSelect).not.toHaveBeenCalled();
    days[2].focus();
    expect(days[2]).toHaveFocus();
    await user.click(days[1]);
    expect(onSelect).toHaveBeenCalledWith('2026-12-20');
  });
});

function ControlledList({ courts = COURTS }: { courts?: CourtSlots[] }) {
  const [open, setOpen] = useState<string | null>(firstFreeHour(hourGroups(courts)));
  const [earlier, setEarlier] = useState(false);
  return (
    <HourList
      courts={courts}
      openStart={open}
      onOpenChange={setOpen}
      showEarlier={earlier}
      onToggleEarlier={() => setEarlier((v) => !v)}
      selectedKey={null}
      highlightKey={null}
      onPick={() => {}}
    />
  );
}

const row = (time: string) =>
  screen.getByRole('button', { name: new RegExp(`^${time}, .* free$`) });

describe('HourList', () => {
  it('rows say how many courts are free and which court is yours', () => {
    render(<ControlledList />);
    expect(row('5:00 PM')).toHaveAccessibleName('5:00 PM, 0 of 5 courts free');
    expect(row('6:00 PM')).toHaveAccessibleName('6:00 PM, Yours · Court 2, 1 of 5 courts free');
    expect(row('7:00 PM')).toHaveAccessibleName('7:00 PM, 2 of 5 courts free');
    // Visible: "Yours · Court 2" then "1 of 5 free".
    expect(row('6:00 PM')).toHaveTextContent('Yours · Court 2');
  });

  it('opens the first free hour on load, with every court in words and the hint', () => {
    render(<ControlledList />);
    expect(row('6:00 PM')).toHaveAttribute('aria-expanded', 'true');
    const cells = screen.getByRole('group', { name: '6:00 PM courts' });
    expect(
      within(cells)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Court 1 Free',
      'Court 2 Yours',
      'Court 3 Booked',
      'Court 4 Booked',
      'Court 5 Booked',
    ]);
    expect(within(cells).getByText("Pick one court. It's yours for the hour.")).toBeVisible();
  });

  it('opens one hour at a time and moves focus to its first free court', async () => {
    const user = userEvent.setup();
    render(<ControlledList />);
    await user.click(row('7:00 PM'));
    expect(row('7:00 PM')).toHaveAttribute('aria-expanded', 'true');
    expect(row('6:00 PM')).toHaveAttribute('aria-expanded', 'false');
    const cells = screen.getByRole('group', { name: '7:00 PM courts' });
    expect(row('7:00 PM')).toHaveAttribute('aria-controls', cells.id);
    expect(
      screen.getByRole('button', { name: '7:00 PM, Court 1, Free, book the whole court' }),
    ).toHaveFocus();
    expect(
      within(cells)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Court 1 Free',
      'Court 2 Free',
      'Court 3 Booked',
      'Court 4 Closed · Practice',
      'Court 5 Limit reached',
    ]);
    // No free court: focus goes to the first court, and the hint is not shown.
    await user.click(row('5:00 PM'));
    expect(
      screen.getByRole('button', { name: '5:00 PM, Court 1, Booked, by someone else' }),
    ).toHaveFocus();
    expect(screen.queryByText("Pick one court. It's yours for the hour.")).toBeNull();
  });

  it('past hours are text rows that say "Over"; earlier ones fold behind "Earlier"', async () => {
    const user = userEvent.setup();
    render(<ControlledList />);
    const list = screen.getByRole('list', { name: 'Times' });
    expect(list).toHaveTextContent('4:00 PM, Over');
    expect(list).not.toHaveTextContent('3:00 PM, Over');
    expect(screen.queryByRole('button', { name: /^4:00 PM/ })).toBeNull();
    const earlier = screen.getByRole('button', { name: 'Earlier times (1)' });
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    await user.click(earlier);
    expect(list).toHaveTextContent('3:00 PM, Over');
    expect(screen.getByRole('button', { name: 'Hide earlier times' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    for (const past of list.querySelectorAll('[data-past]')) {
      expect(past.querySelector('button, [tabindex]')).toBeNull();
    }
  });

  it('opens nothing when no hour has a free court, and keeps courts read-only when asked', async () => {
    const user = userEvent.setup();
    const full = [court(1, [[17, 'full']])];
    render(
      <SlotsReadOnlyContext.Provider value>
        <ControlledList courts={[full[0]]} />
      </SlotsReadOnlyContext.Provider>,
    );
    expect(screen.queryAllByRole('button', { expanded: true })).toHaveLength(0);
    await user.click(row('5:00 PM'));
    expect(row('5:00 PM')).toHaveAttribute('aria-expanded', 'true');
  });

  it('the read-only grid (ID not approved) shows the courts but none can be picked', () => {
    render(
      <SlotsReadOnlyContext.Provider value>
        <ControlledList />
      </SlotsReadOnlyContext.Provider>,
    );
    const free = screen.getByRole('button', { name: /^6:00 PM, Court 1, Free/ });
    expect(free).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText("Pick one court. It's yours for the hour.")).toBeNull();
  });
});
