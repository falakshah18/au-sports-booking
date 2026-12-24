import { describe, expect, it } from 'vitest';
import type { BlockConflict, BlockPreview, BlockUpdatePreview } from '@/lib/api/types';
import {
  blockButtonLabel,
  conflictButtonLabel,
  lastAllowedDay,
  previewRefuses,
} from './blockModel';
import { mergeUpdatePreviews } from './queries';

const conflict = (id: string, reason: string): BlockConflict => ({
  block_id: id,
  venue_id: 1,
  venue_name: 'Court 1',
  block_date: '2026-12-11',
  start_time: '2026-12-11T18:00:00+05:30',
  end_time: '2026-12-11T19:00:00+05:30',
  reason,
});

const preview = (over: Partial<BlockPreview>): BlockPreview => ({
  dates: [],
  blocks_count: 1,
  affected_bookings_count: 0,
  affected_students_count: 0,
  affected_dates: [],
  bookings: [],
  bookings_truncated: false,
  can_create: true,
  block_conflicts: [],
  ...over,
});

describe('block clash labels', () => {
  it('names the outcome when the block can be created', () => {
    expect(blockButtonLabel(preview({ affected_bookings_count: 5 }), 1)).toBe(
      'Block & cancel 5 bookings',
    );
    expect(blockButtonLabel(preview({}), 2)).toBe('Block courts');
  });

  it('shows the overlap instead of the save text when can_create is false', () => {
    const p = preview({
      can_create: false,
      affected_bookings_count: 3,
      block_conflicts: [conflict('a', 'Practice')],
    });
    expect(previewRefuses(p)).toBe(true);
    expect(blockButtonLabel(p, 1)).toBe('Overlaps the “Practice” block');
    expect(conflictButtonLabel([conflict('a', 'Practice'), conflict('b', 'Tournament')])).toBe(
      'Overlaps 2 other blocks',
    );
    expect(conflictButtonLabel([])).toBe("These times can't be blocked");
  });

  it('merges per-row edit previews (de-duplicated bookings, any refusal wins)', () => {
    const booking = {
      booking_id: 'b1',
      user_id: 'u1',
      student_name: 'A',
      student_short_name: 'A',
      booked_by_staff: false,
      venue_id: 1,
      venue_name: 'Court 1',
      sport_name: 'Badminton',
      start_time: '2026-12-11T16:00:00+05:30',
      end_time: '2026-12-11T17:00:00+05:30',
    };
    const part = (over: Partial<BlockUpdatePreview>): BlockUpdatePreview => ({
      dates: ['2026-12-11'],
      blocks_count: 1,
      affected_dates: ['2026-12-11'],
      bookings_truncated: false,
      affected_bookings_count: 1,
      affected_students_count: 1,
      bookings: [booking],
      can_update: true,
      block_conflicts: [],
      ...over,
    });
    const merged = mergeUpdatePreviews([
      part({}),
      part({ can_update: false, block_conflicts: [conflict('c', 'Practice')] }),
    ]);
    expect(merged).toMatchObject({
      affected_bookings_count: 1,
      affected_students_count: 1,
      can_update: false,
    });
    expect(merged.block_conflicts).toHaveLength(1);
  });
});

describe('lastAllowedDay with an empty first day (regression)', () => {
  it('returns an empty string instead of throwing', () => {
    const rules = {
      today: '2026-12-16',
      maxSeriesDays: 90,
      granularity: 60,
      opening: '08:00',
      closing: '21:00',
    };
    expect(lastAllowedDay({ firstDay: '' }, rules)).toBe('');
    // Up to maxSeriesDays (90) days after the first day, as the API counts (raters, 22 Dec 2026).
    expect(lastAllowedDay({ firstDay: '2026-12-16' }, rules)).toBe('2027-03-16');
  });
});
