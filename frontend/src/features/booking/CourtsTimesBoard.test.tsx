import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
      'Badminton: courts and times. Each cell says whether the slot is available or booked.',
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

  it('names every cell by time, state and court, and only an available one picks', async () => {
    const { table, onPick } = renderBoard();
    const user = userEvent.setup();
    const names = within(table)
      .getAllByRole('button', { name: /^\d/ })
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      '2:00 PM, Booked, Court 1, by someone else',
      '3:00 PM, Avl, Court 1, book the whole court',
      '4:00 PM, Closed · Practice, Court 1',
      '2:00 PM, Avl, Court 2, book the whole court',
      '3:00 PM, Yours, Court 2',
      "4:00 PM, Limit reached, Court 2, you've used your bookings for this sport on this day",
    ]);
    await user.click(within(table).getByRole('button', { name: /^3:00 PM, Avl, Court 1/ }));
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
    const linked = screen.getByRole('button', { name: /^2:00 PM, Avl, Court 2/ });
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

  it('says "Today’s booking hours have ended." when every hour is over', () => {
    const { table } = renderBoard({
      courts: [
        court(1, 'Court 1', [slot(8, 'past'), slot(9, 'past')]),
        court(2, 'Court 2', [slot(8, 'past'), slot(9, 'past')]),
      ],
    });
    expect(within(table).getAllByText('Today’s booking hours have ended.')).toHaveLength(2);
    expect(within(table).queryByText('No more times today.')).toBeNull();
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
      screen.getByRole('button', { name: `3:00 PM, Avl, ${long}, book the whole court` }),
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
    const track = container.querySelector('.h-\\[3px\\]') as HTMLElement;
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
    const { container } = render(<BoardNote courts={[]} readOnly={false} now={NOW} {...props} />);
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
      'Court 1, Court 2 and Court 3 are closed 6:00 – 7:00 PM for practice. Each slot is one hour. Choose an available time to book it.',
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
      }),
    ).toBe(
      'Court 1 is closed 5:00 – 7:00 PM for team practice. Court 1 is closed 7:00 – 8:00 PM for net repair. Each slot is one hour. No available times are left on this day.',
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
      'Court 1 is closed 4:00 – 5:00 PM for a. Court 2 is closed 5:00 – 6:00 PM for b. Other closed times say why in the cell. Each slot is one hour. No available times are left on this day.',
    );
  });

  it('a closure with no reason (or only spaces) says only when', () => {
    expect(
      note({
        courts: [court(1, 'Court 1', [slot(16, 'blocked', '   '), slot(17, 'blocked', null)])],
      }),
    ).toBe(
      'Court 1 is closed 4:00 – 6:00 PM. Each slot is one hour. No available times are left on this day.',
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
      `Court 1 is closed 4:00 – 5:00 PM ${words} Each slot is one hour. No available times are left on this day.`,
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
      'Court 1 is closed 6:00 – 7:00 PM for practice. Court 2 is closed 7:00 – 8:00 PM for coaching. Each slot is one hour. No available times are left on this day.',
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

  it('with no courts says nothing is available, never how to book', () => {
    expect(note()).toBe('No available times are left on this day.');
  });

  it('says the quota is why nothing can be booked, not that nothing is available', () => {
    expect(note({ courts: [court(1, 'Court 1', [slot(18, 'limit')])] })).toBe(
      "Each slot is one hour. You've used your bookings for this day.",
    );
  });

  it('still invites a choice while a slot is available', () => {
    expect(note({ courts: [court(1, 'Court 1', [slot(18, 'last')])] })).toBe(
      'Each slot is one hour. Choose an available time to book it.',
    );
  });
});

/*
 * Raters, 22 Dec 2026 (a11y): every cell was a tab stop, 24 per court, so a keyboard user had to
 * press Tab about 100 times to get past the board. Now the board is one tab stop and the arrow keys
 * move between cells (a roving tabindex); the cells keep their full names.
 */
describe('CourtsTimesBoard: one tab stop, arrow keys inside', () => {
  const cells = () => screen.getAllByRole('button').filter((b) => b.hasAttribute('data-state'));
  const tabStops = () => cells().filter((b) => b.tabIndex === 0);

  it('only one cell is in the tab order: the first available one', () => {
    renderBoard();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toHaveAccessibleName('3:00 PM, Avl, Court 1, book the whole court');
    for (const cell of cells()) expect([0, -1]).toContain(cell.tabIndex);
  });

  it('the cell the sheet is open for (or the linked one) is the tab stop', () => {
    renderBoard({ selectedKey: slotKey(2, iso(14 * 60)) });
    expect(tabStops()[0]).toHaveAccessibleName(/^2:00 PM, .*Court 2/);
  });

  it('arrows move across times and courts, Home/End to the row ends, and never wrap', async () => {
    const user = userEvent.setup();
    renderBoard();
    await user.tab(); // "Earlier times (1)" in the head row
    await user.tab(); // the board's one stop
    expect(document.activeElement).toHaveAccessibleName(/^3:00 PM, Avl, Court 1/);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 1/);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 1/);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 2/);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 2/);
    await user.keyboard('{Home}');
    expect(document.activeElement).toHaveAccessibleName(/^2:00 PM, .*Court 2/);
    await user.keyboard('{End}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 2/);
    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(document.activeElement).toHaveAccessibleName(/^3:00 PM, .*Court 1/);
    // The cell last visited stays the tab stop: Tab out and back lands there.
    expect(tabStops()).toEqual([document.activeElement]);
  });

  it('Ctrl+Home and Ctrl+End go to the first and last cell of the board', async () => {
    const user = userEvent.setup();
    renderBoard();
    act(() => tabStops()[0].focus());
    await user.keyboard('{Control>}{End}{/Control}');
    expect(document.activeElement).toHaveAccessibleName(/^4:00 PM, .*Court 2/);
    await user.keyboard('{Control>}{Home}{/Control}');
    expect(document.activeElement).toHaveAccessibleName(/^2:00 PM, .*Court 1/);
  });

  it('one Tab leaves the board for what comes after it', async () => {
    const user = userEvent.setup();
    render(
      <>
        <CourtsTimesBoard
          courts={[court(1, 'Court 1', [slot(15, 'open'), slot(16, 'open'), slot(17, 'open')])]}
          sportName="Badminton"
          showEarlier={false}
          onToggleEarlier={() => {}}
          selectedKey={null}
          highlightKey={null}
          onPick={() => {}}
          now={NOW}
        />
        <button type="button">After the board</button>
      </>,
    );
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName(/^3:00 PM/);
    await user.tab();
    expect(screen.getByRole('button', { name: 'After the board' })).toHaveFocus();
  });

  it('Enter on the focused cell still opens it', async () => {
    const user = userEvent.setup();
    const { onPick } = renderBoard();
    act(() => tabStops()[0].focus());
    await user.keyboard('{ArrowDown}{ArrowLeft}{Enter}');
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ venue_id: 2 }),
      expect.objectContaining({ start: iso(14 * 60) }),
    );
  });

  it("says how to move, as the table's description (the name stays short)", () => {
    const { table } = renderBoard();
    expect(table).toHaveAccessibleName(
      'Badminton: courts and times. Each cell says whether the slot is available or booked.',
    );
    expect(table).toHaveAccessibleDescription(
      'Use the arrow keys to move between times and courts.',
    );
  });

  it('a board that changes (a slot booked, earlier times shown) keeps exactly one tab stop', () => {
    const { rerender } = renderBoard();
    rerender(
      <CourtsTimesBoard
        courts={[court(3, 'Court 3', [slot(18, 'open')])]}
        sportName="Badminton"
        showEarlier
        onToggleEarlier={() => {}}
        selectedKey={null}
        highlightKey={null}
        onPick={() => {}}
        now={NOW}
      />,
    );
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toHaveAccessibleName(/^6:00 PM, Avl, Court 3/);
  });
});

/*
 * Raters, 22 Dec 2026 (desktop D01): the board was cut off at every desktop size with nothing to
 * say there were more times; a mouse user without a trackpad could not scroll it.
 */
describe('CourtsTimesBoard: earlier and later buttons when the board is wider than the screen', () => {
  function overflow(scroller: HTMLElement, { scrollWidth = 1200, clientWidth = 600 } = {}) {
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: scrollWidth });
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: clientWidth });
    const scrollBy = vi.fn((options?: ScrollToOptions) => {
      const left = options?.left ?? 0;
      scroller.scrollLeft = Math.max(
        0,
        Math.min(scrollWidth - clientWidth, scroller.scrollLeft + left),
      );
      fireEvent.scroll(scroller);
    });
    scroller.scrollBy = scrollBy as unknown as HTMLElement['scrollBy'];
    fireEvent.scroll(scroller);
    return scrollBy;
  }

  it('shows two buttons that scroll most of a screen, off at each end', async () => {
    const user = userEvent.setup();
    const { table } = renderBoard();
    const scroller = table.parentElement!;
    const scrollBy = overflow(scroller);
    const later = await screen.findByRole('button', { name: 'Scroll to later times' });
    const earlier = screen.getByRole('button', { name: 'Scroll to earlier times' });
    expect(earlier).toHaveAttribute('aria-disabled', 'true');
    await user.click(later);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 480 }));
    await user.click(later);
    expect(later).toHaveAttribute('aria-disabled', 'true');
    expect(earlier).not.toHaveAttribute('aria-disabled');
    await user.click(earlier);
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: -480 }));
  });

  it('has no buttons when everything fits', () => {
    renderBoard();
    expect(screen.queryByRole('button', { name: 'Scroll to later times' })).not.toBeInTheDocument();
  });
});

/*
 * Review of #354 (student-7): the court names stay pinned on the left while the hours scroll under
 * them, and the browser's own focus scrolling ignores that. Moving left with the arrow keys (or
 * Tab back into a scrolled board) focused a cell under the names, out of sight (WCAG 2.4.11).
 * Here jsdom gets a phone's layout: a 390px scroller, the pinned column 92px, cells 60px.
 */
describe('CourtsTimesBoard: a focused cell is never hidden under the court names', () => {
  const PINNED = 92;
  const CELL = 60;
  const VIEW = 390;
  /** The focus ring reaches 5px past the button (3px wide, 2px out). */
  const RING = 5;

  const box = (left: number, width: number) =>
    ({
      left,
      right: left + width,
      x: left,
      width,
      top: 0,
      y: 0,
      bottom: 40,
      height: 40,
      toJSON: () => ({}),
    }) as DOMRect;

  function phoneLayout(table: HTMLElement) {
    const scroller = table.parentElement!;
    let scrollLeft = 0;
    const columns = table.querySelectorAll('thead th').length - 1;
    const max = PINNED + columns * CELL - VIEW;
    Object.defineProperty(scroller, 'scrollLeft', {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, Math.min(max, value));
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this === scroller) return box(0, VIEW);
      if (this.matches('th[scope="row"]') || this.matches('thead th:first-child')) {
        return box(0, PINNED);
      }
      const td = this.closest('td');
      if (!td) return box(0, 0);
      const column = [...td.parentElement!.children].indexOf(td) - 1;
      const left = PINNED + column * CELL - scrollLeft;
      // The button sits 3px inside its cell on each side, 6px on the left in the first hour.
      const inset = column === 0 ? 6 : 3;
      return this === td ? box(left, CELL) : box(left + inset, CELL - inset - 3);
    });
    return scroller;
  }

  const hours = [15, 16, 17, 18, 19, 20, 21, 22];
  const wideBoard = () =>
    renderBoard({
      courts: [
        court(
          1,
          'Court 1',
          hours.map((hour) => slot(hour, 'open')),
        ),
      ],
    });

  function expectClearOfNames(scroller: HTMLElement) {
    const focused = document.activeElement as HTMLElement;
    expect(focused.closest('td')).not.toBeNull();
    const pinnedRight = scroller.querySelector('th[scope="row"]')!.getBoundingClientRect().right;
    const left = focused.getBoundingClientRect().left;
    // The cell itself is never under the names, and its ring is clear of them too (the first
    // hour has room for it: see below).
    expect(left - RING).toBeGreaterThanOrEqual(pinnedRight);
  }

  /*
   * Round 3 (student-r2-8): round 2 lifted a focused cell over the names (`z-20` over their
   * `z-10`) so the first hour's ring showed whole; scrolled afterwards without moving focus (a
   * swipe after an Invite link focused its cell, a trackpad), the cell covered "Court N". Now the
   * names always stay on top, and the first hour has room for its ring beside them instead.
   */
  it('a focused cell is never lifted over the pinned names', () => {
    wideBoard();
    const cell = screen.getByRole('button', { name: /^3:00 PM, Avl/ }).closest('[data-slot-key]')!;
    expect(cell.className).not.toMatch(/(^|\s|:)z-/);
    expect(cell).not.toHaveClass('relative');
  });

  it('the first hour has room for its ring next to the names (6px; the ring reaches 5px)', () => {
    const { table } = wideBoard();
    for (const row of table.querySelectorAll('tbody tr')) {
      const cells = [...row.querySelectorAll('td')];
      expect(cells[0]).toHaveClass('pl-1.5');
      for (const other of cells.slice(1)) expect(other).not.toHaveClass('pl-1.5');
    }
  });

  it('ArrowLeft from the end of a scrolled board never lands under the court names', async () => {
    const user = userEvent.setup();
    const { table } = wideBoard();
    const scroller = phoneLayout(table);
    act(() => {
      scroller.scrollLeft = 10_000; // scrolled to the last hours
    });
    await user.click(screen.getByRole('button', { name: /^10:00 PM, Avl/ }));
    for (let step = 0; step < hours.length - 1; step++) {
      await user.keyboard('{ArrowLeft}');
      expectClearOfNames(scroller);
    }
    expect(document.activeElement).toHaveAccessibleName(/^3:00 PM, Avl/);
    expect(scroller.scrollLeft).toBe(0);
  });

  it('Tab back into a board scrolled past its tab stop brings that cell out from under the names', () => {
    const { table } = wideBoard();
    const scroller = phoneLayout(table);
    const stop = screen.getByRole('button', { name: /^5:00 PM, Avl/ });
    act(() => {
      scroller.scrollLeft = 150; // 5 PM now sits under the court names
    });
    act(() => stop.focus());
    expectClearOfNames(scroller);
  });

  it('a cell already clear of the names does not scroll the board', async () => {
    const user = userEvent.setup();
    const { table } = wideBoard();
    const scroller = phoneLayout(table);
    await user.click(screen.getByRole('button', { name: /^3:00 PM, Avl/ }));
    await user.keyboard('{ArrowRight}');
    expect(scroller.scrollLeft).toBe(0);
  });
});

/*
 * Round 3 (student-r2-4, student-r2-5): from 768px the board's scroller has no padding, and an
 * overflow box clips its content's focus rings at its edge. The last hour's ring lost 2px on the
 * right, and "Earlier" (pulled 4px left) lost its whole left side; its top lost 1px at every width.
 * The board now reaches out past the column on both sides, by what the rings need, with the
 * same padding inside, so nothing moves and the rings fit (measured in Chrome: see the report).
 */
describe('CourtsTimesBoard: room for the focus rings at the edges', () => {
  it('from 768px the scroller has 6px inside its right edge, reaching 6px past the column', () => {
    const { table } = renderBoard();
    const scroller = table.parentElement!;
    expect(scroller).toHaveClass('pr-5', 'md:pr-1.5');
    expect(scroller.parentElement).toHaveClass('md:-mr-1.5');
  });

  it('from 768px the court column has 10px on the left, reaching 10px past the column', () => {
    const { table } = renderBoard();
    const scroller = table.parentElement!;
    expect(scroller.parentElement).toHaveClass('md:-ml-2.5');
    const corner = table.querySelector<HTMLElement>('thead th')!;
    expect(corner).toHaveClass('pl-5', 'md:pl-2.5', 'md:w-[5.125rem]');
    for (const names of table.querySelectorAll('th[scope="row"]')) {
      expect(names).toHaveClass('pl-5', 'md:pl-2.5');
    }
  });

  it('"Earlier" has 6px above it inside the board (its ring reaches 5px)', () => {
    const { table } = renderBoard();
    const corner = table.querySelector<HTMLElement>('thead th')!;
    expect(within(corner).getByRole('button', { name: /^Earlier times/ })).toBeInTheDocument();
    expect(corner).toHaveClass('pt-1.5');
    expect(corner).not.toHaveClass('py-1');
  });
});

/*
 * Round 4 (student-r3-3): the screen-reader words inside the cells ("The time from your link",
 * "No time") are absolutely positioned. With no positioned box between them and the page's,
 * the scroller did not clip them: a link to a later hour put them past the right edge and the
 * page could be dragged sideways on a phone (measured in Chrome: see the report). The scroller is
 * their containing block now; the cells are still never lifted over the court names.
 */
describe('CourtsTimesBoard: the words for screen readers stay inside the board', () => {
  it('the scroller is positioned (it clips them), with no z-index of its own', () => {
    const { table } = renderBoard();
    const scroller = table.parentElement!;
    expect(scroller).toHaveClass('relative', 'overflow-x-auto');
    expect(scroller.className).not.toMatch(/(^|\s|:)z-/);
    const cell = table.querySelector('[data-slot-key]')!;
    expect(cell.className).not.toMatch(/(^|\s|:)z-/);
  });
});
