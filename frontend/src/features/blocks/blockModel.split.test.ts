import { describe, expect, it } from 'vitest';
import type { Block } from '@/lib/api/types';
import {
  defaultEditChoice,
  groupBlocks,
  removalTargetsFor,
  scopeOptions,
  targetsFor,
} from './blockModel';

/*
 * Review of #354, round 3 (staff-r2-5, already on main): a day of a series moved on its own gets
 * its own card, with no "Which days?" choice, but it still sent `scope=series`, and the API then
 * removed or changed every day of the series still to come.
 */
const row = (over: Partial<Block>): Block => ({
  id: 'b',
  venue_id: 1,
  recurrence_group_id: 'g',
  block_date: '2026-12-11',
  start_time: '2026-12-11T18:00:00+05:30',
  end_time: '2026-12-11T19:00:00+05:30',
  reason: 'Practice',
  created_at: '2026-12-01T10:00:00+05:30',
  venue_name: 'Court 1',
  sport_id: 1,
  sport_name: 'Badminton',
  created_by_name: 'Sonia Mehta',
  students_notified: 0,
  series: null,
  ...over,
});

const groups = groupBlocks([
  row({ id: 's1' }),
  row({ id: 's2', venue_id: 2, venue_name: 'Court 2' }),
  row({
    id: 's3',
    block_date: '2026-12-14',
    start_time: '2026-12-14T18:00:00+05:30',
    end_time: '2026-12-14T19:00:00+05:30',
  }),
  // 16 Dec moved to 7-8 PM on its own, on both courts.
  row({
    id: 'm1',
    block_date: '2026-12-16',
    start_time: '2026-12-16T19:00:00+05:30',
    end_time: '2026-12-16T20:00:00+05:30',
  }),
  row({
    id: 'm2',
    venue_id: 2,
    venue_name: 'Court 2',
    block_date: '2026-12-16',
    start_time: '2026-12-16T19:00:00+05:30',
    end_time: '2026-12-16T20:00:00+05:30',
  }),
]);
const main = groups.find((g) => g.start === '18:00')!;
const moved = groups.find((g) => g.start === '19:00')!;

describe('the card of a day moved on its own acts on that card only', () => {
  it('is its own card, not a series, but keeps the series id', () => {
    expect(moved.isSeries).toBe(false);
    expect(moved.groupId).toBe('g');
  });

  it('an edit sends each of its rows on its own', () => {
    expect(targetsFor(moved, 'all')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
    expect(targetsFor(moved, 'day')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
  });

  it('so does a removal', () => {
    expect(removalTargetsFor(moved, 'all')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
    expect(removalTargetsFor(moved, 'day')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
  });

  it('"The whole series" on any card of it sends the series (round 5)', () => {
    expect(main.isSeries).toBe(true);
    expect(targetsFor(main, 'series').scope).toBe('series');
    expect(removalTargetsFor(main, 'series').scope).toBe('series');
    expect(targetsFor(moved, 'series')).toEqual({ ids: ['m1'], scope: 'series' });
  });
});

describe('what "Every day" covers (round 3b)', () => {
  it('every day of the series not ended yet, the day moved on its own included', () => {
    // The API removes or changes every row of the recurrence group (`_target_rows`).
    expect(main.dates).toEqual(['2026-12-11', '2026-12-14']);
    expect(main.seriesDates).toEqual(['2026-12-11', '2026-12-14', '2026-12-16']);
    expect(moved.seriesDates).toEqual(main.seriesDates);
  });

  it('a one-off block covers its own day', () => {
    const [once] = groupBlocks([row({ id: 'o', recurrence_group_id: null })]);
    expect(once.seriesDates).toEqual(['2026-12-11']);
  });
});

/*
 * Round 5 (staff-r4-2, r4-4, r4-5): round 4 made the card with the most days "the series". Once
 * the days moved to one new time outnumbered the untouched ones, the moved card was the series:
 * its "Every day" (the edit's default) also changed the untouched day, and called that day
 * "changed on its own". There is no telling which card holds the original days, so no card is
 * "the series" now: "Every day" is always that card's own days, and a split series offers "The
 * whole series" on every card, as a choice of its own.
 */
describe('a series split over several cards (round 5)', () => {
  const at = (id: string, date: string, start: string, end: string, venue = 1) =>
    row({
      id,
      venue_id: venue,
      venue_name: `Court ${venue}`,
      block_date: date,
      start_time: `${date}T${start}:00+05:30`,
      end_time: `${date}T${end}:00+05:30`,
    });
  // Mon 28 and Tue 29 Dec moved to 7-8 PM one by one; Wed 30 Dec untouched at 6-7 PM.
  const cards = groupBlocks([
    at('m1', '2026-12-28', '19:00', '20:00'),
    at('m2', '2026-12-29', '19:00', '20:00'),
    at('u1', '2026-12-30', '18:00', '19:00'),
  ]);
  const movedDays = cards.find((g) => g.start === '19:00')!;
  const untouched = cards.find((g) => g.start === '18:00')!;
  const labels = (g: typeof movedDays) => scopeOptions(g).map((o) => o.label);

  it('the two moved days: only the first, their own two, or the whole series', () => {
    expect(labels(movedDays)).toEqual([
      'Only Mon 28 Dec',
      'Every day on this card (2 days)',
      'The whole series (3 days, including 1 on other cards)',
    ]);
    expect(scopeOptions(movedDays).map((o) => o.days)).toEqual([1, 2, 3]);
  });

  it('the untouched day: only that day, or the whole series', () => {
    expect(labels(untouched)).toEqual([
      'Only Wed 30 Dec',
      'The whole series (3 days, including 2 on other cards)',
    ]);
  });

  it('no label calls any day "changed on its own"', () => {
    expect([...labels(movedDays), ...labels(untouched)].join(' ')).not.toMatch(/changed/);
  });

  it('"Every day on this card" sends its own rows one by one; only "The whole series" sends the series', () => {
    expect(targetsFor(movedDays, 'all')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
    expect(removalTargetsFor(movedDays, 'all')).toEqual({ ids: ['m1', 'm2'], scope: 'single' });
    expect(targetsFor(movedDays, 'day')).toEqual({ ids: ['m1'], scope: 'single' });
    expect(targetsFor(untouched, 'day')).toEqual({ ids: ['u1'], scope: 'single' });
    expect(targetsFor(untouched, 'series')).toEqual({ ids: ['u1'], scope: 'series' });
    expect(removalTargetsFor(untouched, 'series')).toEqual({
      ids: ['u1', 'm1', 'm2'],
      scope: 'series',
    });
  });

  it('the edit starts on the card’s own days, never the whole series', () => {
    expect(defaultEditChoice(movedDays)).toBe('all');
    expect(defaultEditChoice(untouched)).toBe('day');
  });

  it('the same whichever card has more days (3 untouched, 2 moved)', () => {
    const more = groupBlocks([
      at('a1', '2026-12-11', '18:00', '19:00'),
      at('a2', '2026-12-14', '18:00', '19:00'),
      at('a3', '2026-12-18', '18:00', '19:00'),
      at('b1', '2026-12-16', '19:00', '20:00'),
      at('b2', '2026-12-21', '19:00', '20:00'),
    ]);
    for (const card of more) {
      expect(scopeOptions(card).at(-1)!.label).toMatch(/^The whole series \(5 days, including/);
      expect(targetsFor(card, 'all').scope).toBe('single');
    }
  });

  it('a series on one card keeps "Every day in this series", sent as the series', () => {
    const [whole] = groupBlocks([
      at('w1', '2026-12-28', '18:00', '19:00'),
      at('w2', '2026-12-29', '18:00', '19:00'),
    ]);
    expect(labels(whole)).toEqual(['Only Mon 28 Dec', 'Every day in this series (2 days)']);
    expect(targetsFor(whole, 'all')).toEqual({ ids: ['w1'], scope: 'series' });
    expect(defaultEditChoice(whole)).toBe('all');
  });

  it('a one-off block offers no choice', () => {
    const [once] = groupBlocks([row({ id: 'o', recurrence_group_id: null })]);
    expect(scopeOptions(once)).toEqual([]);
    expect(targetsFor(once, defaultEditChoice(once))).toEqual({ ids: ['o'], scope: 'single' });
  });
});
