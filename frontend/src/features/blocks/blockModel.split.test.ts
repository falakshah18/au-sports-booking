import { describe, expect, it } from 'vitest';
import type { Block } from '@/lib/api/types';
import { groupBlocks, removalTargetsFor, targetsFor } from './blockModel';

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

  it('"Every day" on the real series card still sends the series', () => {
    expect(main.isSeries).toBe(true);
    expect(targetsFor(main, 'all').scope).toBe('series');
    expect(removalTargetsFor(main, 'all').scope).toBe('series');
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
