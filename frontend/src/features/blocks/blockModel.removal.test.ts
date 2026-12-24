import { describe, expect, it } from 'vitest';
import type { Block } from '@/lib/api/types';
import { groupBlocks, removalTargetsFor, targetsFor } from './blockModel';

/* Live test of #354 (23 Dec 2026, staff-2): what "Remove" sends for a card. */
const row = (over: Partial<Block>): Block => ({
  id: 'b',
  venue_id: 1,
  recurrence_group_id: null,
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

const series = groupBlocks([
  row({
    id: 's1',
    recurrence_group_id: 'g',
    block_date: '2026-12-14',
    start_time: '2026-12-14T18:00:00+05:30',
    end_time: '2026-12-14T19:00:00+05:30',
  }),
  row({ id: 's2', recurrence_group_id: 'g', venue_id: 2, venue_name: 'Court 2' }),
  row({ id: 's3', recurrence_group_id: 'g' }),
])[0];

const oneOff = groupBlocks([
  row({ id: 'a' }),
  row({ id: 'b', venue_id: 2, venue_name: 'Court 2' }),
  row({ id: 'c', venue_id: 3, venue_name: 'Court 3' }),
])[0];

describe('removalTargetsFor', () => {
  it('a whole series: every row of the card as an anchor, the anchor of targetsFor first', () => {
    expect(targetsFor(series, 'all')).toEqual({ ids: ['s3'], scope: 'series' });
    expect(removalTargetsFor(series, 'all')).toEqual({
      ids: ['s3', 's2', 's1'],
      scope: 'series',
    });
  });

  it('one day of a series, or a one-off block on several courts: each row on its own', () => {
    expect(removalTargetsFor(series, 'day')).toEqual({ ids: ['s3', 's2'], scope: 'single' });
    expect(removalTargetsFor(oneOff, 'day')).toEqual({ ids: ['a', 'b', 'c'], scope: 'single' });
    expect(removalTargetsFor(oneOff, 'all')).toEqual({ ids: ['a', 'b', 'c'], scope: 'single' });
  });
});
