import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CourtSlots, Slot, SlotState } from '@/lib/api/types';
import { slotKey } from './bookingUtils';
import { BoardNote, CourtsTimesBoard, type CourtsTimesBoardProps } from './CourtsTimesBoard';

const DAY = '2026-12-11';
const iso = (minutes: number) => {
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  return `${DAY}T${h}:${m}:00+05:30`;
};

/** One slot from `hour` (24 h clock), `length` minutes long. */
function slot(hour: number, state: SlotState, reason: string | null = null, length = 60): Slot {
  const from = Math.round(hour * 60);
  return {
    start: iso(from),
    end: iso(from + length),
    capacity: 1,
    booked_count: state === 'full' || state === 'mine' ? 1 : 0,
    spots_left: state === 'full' || state === 'mine' ? 0 : 1,
    state,
    is_mine: state === 'mine',
    my_booking_id: state === 'mine' ? 'b-1' : null,
    block_reason: reason,
  };
}

const court = (id: number, name: string, slots: Slot[]): CourtSlots => ({
  venue_id: id,
  name,
  capacity: 1,
  slots,
});

// 2:20 PM on the board's day.
const NOW = Date.parse(`${DAY}T14:20:00+05:30`);

function renderBoard(props: Partial<CourtsTimesBoardProps> = {}) {
  const onPick = vi.fn();
  const onToggleEarlier = vi.fn();
  const courts = props.courts ?? [
    court(1, 'Court 1', [
      slot(13, 'past'),
      slot(14, 'full'),
      slot(15, 'open'),
      slot(16, 'blocked', 'Practice'),
    ]),
    court(2, 'Court 2', [slot(13, 'past'), slot(14, 'open'), slot(15, 'mine'), slot(16, 'limit')]),
  ];
  const view = render(
    <CourtsTimesBoard
      courts={courts}
      sportName="Badminton"
      showEarlier={false}
      onToggleEarlier={onToggleEarlier}
      selectedKey={null}
      highlightKey={null}
      onPick={onPick}
      now={NOW}
      {...props}
    />,
  );
  return { ...view, onPick, onToggleEarlier, table: screen.getByRole('table') };
}

describe('CourtsTimesBoard', () => {
  it('is a table of courts (rows) by hours (columns), named for the sport', () => {
    const { table } = renderBoard();
    expect(table).toHaveAccessibleName(
      'Badminton: courts and times. Each cell says if the court is free.',
    );
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((th) => th.textContent),
    ).toEqual(['Court 1', 'Court 2']);
    // Short heads ("2 PM") read in full ("2:00 PM"); 1 PM is over, so it is folded.
    const heads = within(table).getAllByRole('columnheader').slice(1);
    expect(heads.map((th) => th.textContent)).toEqual(['2 PM', '3 PM', '4 PM']);
    expect(heads.map((th) => th.getAttribute('aria-label'))).toEqual([
      '2:00 PM',
      '3:00 PM',
      '4:00 PM',
    ]);
  });

  it('names every cell by time, state and court, and only a free one picks', async () => {
    const { table, onPick } = renderBoard();
    const user = userEvent.setup();
    const names = within(table)
      .getAllByRole('button', { name: /^\d/ })
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      '2:00 PM, Booked, Court 1, by someone else',
      '3:00 PM, Free, Court 1, book the whole court',
      '4:00 PM, Closed · Practice, Court 1',
      '2:00 PM, Free, Court 2, book the whole court',
      '3:00 PM, Yours, Court 2',
      "4:00 PM, Limit reached, Court 2, you've used your bookings for today",
    ]);
    await user.click(within(table).getByRole('button', { name: /^3:00 PM, Free, Court 1/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toMatchObject({ venue_id: 1 });
    expect(onPick.mock.calls[0][1]).toMatchObject({ start: iso(15 * 60), state: 'open' });
  });

  it('marks the selected cell and rings the one from an invite link', () => {
    renderBoard({
      selectedKey: slotKey(1, iso(15 * 60)),
      highlightKey: slotKey(2, iso(14 * 60)),
    });
    const selected = screen.getByRole('button', { name: '3:00 PM, Selected, Court 1' });
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    const linked = screen.getByRole('button', { name: /^2:00 PM, Free, Court 2/ });
    expect(linked.closest('[data-highlighted]')).not.toBeNull();
    expect(linked).toHaveAccessibleDescription('The time from your link');
  });

  it('puts columns in time order even when courts list different hours', () => {
    const { table } = renderBoard({
      courts: [
        court(1, 'Court 1', [slot(17, 'open'), slot(15, 'open')]),
        court(2, 'Court 2', [slot(16, 'open')]),
      ],
    });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .slice(1)
        .map((th) => th.textContent),
    ).toEqual(['3 PM', '4 PM', '5 PM']);
    // A court without that hour has an empty cell that says so to a screen reader.
    const row2 = within(table).getByRole('rowheader', { name: 'Court 2' }).closest('tr')!;
    expect(within(row2).getAllByText('No time')).toHaveLength(2);
  });

  it('folds the hours that are over behind "Earlier" and says how many', async () => {
    const { onToggleEarlier, rerender } = renderBoard();
    const user = userEvent.setup();
    const earlier = screen.getByRole('button', { name: 'Earlier times (1)' });
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    // The visible word starts the name (WCAG 2.5.3).
    expect(earlier).toHaveTextContent(/^Earlier$/);
    await user.click(earlier);
    expect(onToggleEarlier).toHaveBeenCalledTimes(1);

    rerender(
      <CourtsTimesBoard
        courts={[court(1, 'Court 1', [slot(13, 'past'), slot(14, 'open')])]}
        sportName="Badminton"
        showEarlier
        onToggleEarlier={onToggleEarlier}
        selectedKey={null}
        highlightKey={null}
        onPick={vi.fn()}
        now={NOW}
      />,
    );
    const hide = screen.getByRole('button', { name: 'Hide earlier times' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(hide).toHaveTextContent(/^Hide$/);
    expect(screen.getByRole('button', { name: '1:00 PM, Over, Court 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('has no Earlier toggle when nothing is over', () => {
    renderBoard({ courts: [court(1, 'Court 1', [slot(15, 'open')])] });
    expect(screen.queryByRole('button', { name: /Earlier/ })).not.toBeInTheDocument();
  });

  it('says "No more times today." when every hour is over', () => {
    const { table } = renderBoard({
      courts: [
        court(1, 'Court 1', [slot(8, 'past'), slot(9, 'past')]),
        court(2, 'Court 2', [slot(8, 'past'), slot(9, 'past')]),
      ],
    });
    expect(within(table).getAllByText('No more times today.')).toHaveLength(2);
    expect(within(table).getByRole('columnheader', { name: 'Times' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Earlier times (2)' })).toBeInTheDocument();
  });

  it('folds an hour that is over even when a court was closed or yours then', () => {
    // A morning class blocked Court 1 at 9 AM and Ananya played Court 2 at 10 AM. The API says
    // "blocked" and "mine" for those (they outrank "past"), but at 2:20 PM both hours are over:
    // they must fold with the rest, not sit at the start of the board.
    const { table } = renderBoard({
      courts: [
        court(1, 'Court 1', [slot(9, 'blocked', 'PE class'), slot(10, 'past'), slot(15, 'open')]),
        court(2, 'Court 2', [slot(9, 'past'), slot(10, 'mine'), slot(15, 'open')]),
      ],
    });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .slice(1)
        .map((th) => th.textContent),
    ).toEqual(['3 PM']);
    expect(screen.getByRole('button', { name: 'Earlier times (2)' })).toBeInTheDocument();
  });

  it('keeps a closed hour still to come, even when every court is closed', () => {
    const { table } = renderBoard({
      courts: [
        court(1, 'Court 1', [slot(13, 'past'), slot(18, 'blocked', 'Tournament')]),
        court(2, 'Court 2', [slot(13, 'past'), slot(18, 'blocked', 'Tournament')]),
      ],
    });
    expect(within(table).getByRole('columnheader', { name: '6:00 PM' })).toBeInTheDocument();
  });

  it('keeps a walk-in hour that has started but can still be booked', () => {
    const { table } = renderBoard({
      courts: [court(1, 'Court 1', [slot(14, 'open'), slot(15, 'open')])],
    });
    expect(within(table).getByRole('columnheader', { name: '2:00 PM' })).toBeInTheDocument();
  });

  it('shows a very long or right-to-left court name whole, in the row head and the cell names', () => {
    const long = 'Practice court behind the University Centre near the north gate (indoor) 2';
    renderBoard({
      courts: [court(1, long, [slot(15, 'open')]), court(2, 'ملعب ٢ 🏸', [slot(15, 'full')])],
    });
    expect(screen.getByRole('rowheader', { name: long })).toHaveTextContent(long);
    expect(
      screen.getByRole('button', { name: `3:00 PM, Free, ${long}, book the whole court` }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '3:00 PM, Booked, ملعب ٢ 🏸, by someone else' }),
    ).toBeInTheDocument();
  });
});

describe('CourtsTimesBoard — the scroll track under the board', () => {
  const widths = (scroll: number, client: number) => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scroll);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(client);
  };
  afterEach(() => vi.restoreAllMocks());

  it('shows a track with the part in view when the board is wider than the screen', () => {
    widths(800, 400);
    const { container } = renderBoard();
    const scroller = container.querySelector('.overflow-x-auto') as HTMLElement;
    const track = scroller.nextElementSibling as HTMLElement;
    expect(track).toHaveAttribute('aria-hidden', 'true');
    const bar = track.firstElementChild as HTMLElement;
    expect(bar.style.width).toBe('50%');
    expect(bar.style.left).toBe('0%');
    expect(scroller).not.toHaveAttribute('data-scrolled');

    // Swiped to the end: the bar slides right and the court column gets its edge shadow.
    scroller.scrollLeft = 400;
    fireEvent.scroll(scroller);
    expect(bar.style.left).toBe('50%');
    expect(scroller).toHaveAttribute('data-scrolled', 'true');
  });

  it('shows no track when the board fits', () => {
    widths(400, 400);
    const { container } = renderBoard();
    const scroller = container.querySelector('.overflow-x-auto') as HTMLElement;
    expect(scroller.nextElementSibling).toBeNull();
  });

  it('keeps the bar visible on a very wide board', () => {
    widths(10_000, 400);
    const { container } = renderBoard();
    const bar = container.querySelector('.bg-au-red') as HTMLElement;
    expect(bar.style.width).toBe('12%');
  });

  it('works without ResizeObserver (older phones)', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    widths(800, 400);
    expect(() => renderBoard()).not.toThrow();
    vi.unstubAllGlobals();
  });
});

describe('BoardNote', () => {
  const note = (props: Partial<Parameters<typeof BoardNote>[0]> = {}) => {
    const { container } = render(
      <BoardNote courts={[]} readOnly={false} desktop={false} now={NOW} {...props} />,
    );
    return container.querySelector('p')!.textContent;
  };

  it('merges courts closed at the same time for the same reason into one sentence', () => {
    expect(
      note({
        courts: [
          court(1, 'Court 1', [slot(18, 'blocked', 'Practice'), slot(19, 'open')]),
          court(2, 'Court 2', [slot(18, 'blocked', 'Practice'), slot(19, 'open')]),
          court(3, 'Court 3', [slot(18, 'blocked', 'Practice'), slot(19, 'open')]),
        ],
      }),
    ).toBe(
      'Court 1, Court 2 and Court 3 are closed 6:00 – 7:00 PM for practice. Each slot is one hour. Tap a free time to book it.',
    );
  });

  it('joins back-to-back closed hours into one range, and splits different reasons', () => {
    expect(
      note({
        courts: [
          court(1, 'Court 1', [
            slot(17, 'blocked', 'Team practice'),
            slot(18, 'blocked', 'Team practice'),
            slot(19, 'blocked', 'Net repair'),
          ]),
        ],
        desktop: true,
      }),
    ).toBe(
      'Court 1 is closed 5:00 – 7:00 PM for team practice. Court 1 is closed 7:00 – 8:00 PM for net repair. Each slot is one hour. No free times are left on this day.',
    );
  });

  it('names at most two closures; the cells say the rest', () => {
    const text = note({
      courts: [
        court(1, 'Court 1', [slot(16, 'blocked', 'A')]),
        court(2, 'Court 2', [slot(17, 'blocked', 'B')]),
        court(3, 'Court 3', [slot(18, 'blocked', 'C')]),
      ],
    });
    expect(text).toBe(
      'Court 1 is closed 4:00 – 5:00 PM for a. Court 2 is closed 5:00 – 6:00 PM for b. Other closed times say why in the cell. Each slot is one hour. No free times are left on this day.',
    );
  });

  it('a closure with no reason (or only spaces) says only when', () => {
    expect(
      note({
        courts: [court(1, 'Court 1', [slot(16, 'blocked', '   '), slot(17, 'blocked', null)])],
      }),
    ).toBe(
      'Court 1 is closed 4:00 – 6:00 PM. Each slot is one hour. No free times are left on this day.',
    );
  });

  it.each([
    ['PE class', 'for PE class.'],
    ['Inter-college practice', 'for inter-college practice.'],
    ['Net repair.', 'for net repair.'],
    ['Floor polishing!!', 'for floor polishing.'],
    ['  Cleaning  ', 'for cleaning.'],
  ])('writes the reason %j into the sentence cleanly', (reason, words) => {
    expect(note({ courts: [court(1, 'Court 1', [slot(16, 'blocked', reason)])] })).toBe(
      `Court 1 is closed 4:00 – 5:00 PM ${words} Each slot is one hour. No free times are left on this day.`,
    );
  });

  it('does not name a closure that is already over', () => {
    // The 9 AM class is long gone at 2:20 PM; naming it would push out the evening closure.
    expect(
      note({
        courts: [
          court(1, 'Court 1', [slot(9, 'blocked', 'PE class'), slot(18, 'blocked', 'Practice')]),
          court(2, 'Court 2', [slot(9, 'blocked', 'PE class'), slot(19, 'blocked', 'Coaching')]),
        ],
      }),
    ).toBe(
      'Court 1 is closed 6:00 – 7:00 PM for practice. Court 2 is closed 7:00 – 8:00 PM for coaching. Each slot is one hour. No free times are left on this day.',
    );
  });

  it.each([
    [30, 'Each slot is 30 minutes.'],
    [90, 'Each slot is 90 minutes.'],
    [120, 'Each slot is 2 hours.'],
  ])('gives a %i-minute slot length in words', (length, sentence) => {
    expect(note({ courts: [court(1, 'Court 1', [slot(16, 'open', null, length)])] })).toContain(
      sentence,
    );
  });

  it('a read-only board (not approved, or staff looking) gives no booking instruction', () => {
    expect(note({ courts: [court(1, 'Court 1', [slot(16, 'open')])], readOnly: true })).toBe(
      'Each slot is one hour. ',
    );
  });

  it('with no courts says nothing is free, never how to book', () => {
    expect(note()).toBe('No free times are left on this day.');
  });

  it('says the quota is why nothing can be booked, not that nothing is free', () => {
    expect(note({ courts: [court(1, 'Court 1', [slot(18, 'limit')])] })).toBe(
      "Each slot is one hour. You've used your bookings for this day.",
    );
  });

  it('still invites a tap while a slot is free', () => {
    expect(note({ courts: [court(1, 'Court 1', [slot(18, 'last')])] })).toBe(
      'Each slot is one hour. Tap a free time to book it.',
    );
  });
});
