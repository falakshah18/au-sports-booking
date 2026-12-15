import { describe, expect, it } from 'vitest';
import type { Block } from '@/lib/api/types';
import {
  BLOCK_REASON_MAX_LENGTH,
  blockReasonError,
  cleanBlockReason,
  editChanges,
  groupBlocks,
  PREVIEW_REASON,
  targetsFor,
  toBlockInput,
  toPreviewInput,
  validateDraft,
  type BlockDraft,
  type BlockRules,
} from './blockModel';

const rules: BlockRules = {
  today: '2026-12-11',
  maxSeriesDays: 183,
  granularity: 15,
  opening: '08:00',
  closing: '20:00',
};

const draft = (over: Partial<BlockDraft> = {}): BlockDraft => ({
  venueIds: [3],
  firstDay: '2026-12-12',
  start: '16:00',
  end: '17:00',
  repeat: false,
  weekdays: [5],
  until: '2027-01-08',
  reason: 'Team training',
  ...over,
});

describe('block reasons are counted like the API (H22, R1)', () => {
  it('cleans like clean_block_reason: line and paragraph separators become one space', () => {
    expect(cleanBlockReason('  Net\r\n\nrepair\u2028today\u2029 ')).toBe('Net repair today');
    expect(cleanBlockReason('\u200bNet \u202erepair\u202c\u2060')).toBe('Net repair');
    // Joiners inside the text are kept (Hindi, Gujarati, emoji need them).
    expect(cleanBlockReason('क्\u200dष मैच 👨\u200d👩\u200d👧')).toBe(
      'क्\u200dष मैच 👨\u200d👩\u200d👧',
    );
  });

  it('requires a reason a student can see', () => {
    for (const reason of ['', '   ', '\u200b\u2060\ufeff', '\n\t', '\u3164']) {
      expect(blockReasonError(reason)).toBe('Write the reason students will see.');
    }
    expect(blockReasonError('a')).toBeUndefined();
  });

  it('allows at most 120 characters after cleaning, an emoji counting once', () => {
    expect(BLOCK_REASON_MAX_LENGTH).toBe(120);
    expect(blockReasonError('a'.repeat(120))).toBeUndefined();
    expect(blockReasonError('🏸'.repeat(120))).toBeUndefined();
    expect(blockReasonError(`   ${'a'.repeat(120)}\u200b\n`)).toBeUndefined();
    expect(blockReasonError('a'.repeat(121))).toBe('Keep the reason to 120 characters or fewer.');
    expect(blockReasonError('🏸'.repeat(121))).toBe('Keep the reason to 120 characters or fewer.');
  });

  it('refuses a lone surrogate, as the API does', () => {
    expect(blockReasonError('Repair \ud800')).toBe('Write the reason as plain text.');
  });

  it('validates the draft reason with the same rule and sends it cleaned', () => {
    expect(validateDraft(draft({ reason: 'a'.repeat(121) }), rules).reason).toBe(
      'Keep the reason to 120 characters or fewer.',
    );
    expect(validateDraft(draft({ reason: '\u200b' }), rules).reason).toBe(
      'Write the reason students will see.',
    );
    expect(toBlockInput(draft({ reason: ' Team\ntraining \u202e' })).reason).toBe('Team training');
  });
});

describe('the clash check needs a reason too (#235: the preview validates like create)', () => {
  it('sends a stand-in reason while the reason is not written yet or not valid', () => {
    expect(PREVIEW_REASON.length).toBeGreaterThan(0);
    expect(blockReasonError(PREVIEW_REASON)).toBeUndefined();
    expect(toPreviewInput(draft({ reason: '' })).reason).toBe(PREVIEW_REASON);
    expect(toPreviewInput(draft({ reason: 'a'.repeat(200) })).reason).toBe(PREVIEW_REASON);
    const { reason: _r, ...rest } = toPreviewInput(draft({ reason: '' }));
    const { reason: _s, ...expected } = toBlockInput(draft({ reason: '' }));
    expect(rest).toEqual(expected);
  });
});

const row = (over: Partial<Block>): Block => ({
  id: 'b1',
  venue_id: 1,
  recurrence_group_id: null,
  block_date: '2026-12-12',
  start_time: '2026-12-12T09:00:00+05:30',
  end_time: '2026-12-12T10:00:00+05:30',
  reason: 'Repair',
  created_at: '2026-12-01T10:00:00+05:30',
  venue_name: 'Court 1',
  sport_id: 1,
  sport_name: 'Badminton',
  created_by_name: 'Sonia Mehta',
  students_notified: 0,
  series: null,
  ...over,
});

describe('one-off blocks on several courts (the API gives them no recurrence_group_id)', () => {
  it('shows the courts blocked by one save as one card, and edits or removes them together', () => {
    const together = [
      row({ id: 'a', venue_id: 1, venue_name: 'Court 1', students_notified: 1 }),
      row({ id: 'b', venue_id: 2, venue_name: 'Court 2', students_notified: 2 }),
    ];
    // Same court, date, time and reason, saved at another moment: its own card.
    const later = row({
      id: 'c',
      venue_id: 3,
      venue_name: 'Court 3',
      created_at: '2026-12-02T08:00:00+05:30',
    });
    const groups = groupBlocks([...together, later]);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([['a', 'b'], ['c']]);
    expect(groups[0]).toMatchObject({ isSeries: false, cancelledStudents: 3 });
    expect(targetsFor(groups[0], 'all')).toEqual({ ids: ['a', 'b'], scope: 'single' });
  });

  it('shows one save as one card although the API stamps each row a few microseconds apart', () => {
    // The real API (`CreatedAt` default `now_utc`) gives every inserted row its own timestamp:
    // seen in the browser as …04.065013 and …04.065041 for the two courts of one save.
    const groups = groupBlocks([
      row({ id: 'a', venue_id: 1, created_at: '2026-12-15T17:55:04.065013+05:30' }),
      row({ id: 'b', venue_id: 4, created_at: '2026-12-15T17:55:04.065041+05:30' }),
      row({ id: 'c', venue_id: 5, created_at: '2026-12-15T17:55:04.998000+05:30' }),
    ]);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([['a', 'b', 'c']]);
  });

  it('keeps one-off blocks on different days or times apart', () => {
    const groups = groupBlocks([
      row({ id: 'a' }),
      row({
        id: 'b',
        venue_id: 2,
        start_time: '2026-12-12T10:00:00+05:30',
        end_time: '2026-12-12T11:00:00+05:30',
      }),
    ]);
    expect(groups).toHaveLength(2);
  });
});

describe('an edit sends only what changed (#232: a field left out keeps each row its own value)', () => {
  const group = groupBlocks([
    row({
      id: 's1',
      recurrence_group_id: 'g',
      start_time: '2026-12-12T18:00:00+05:30',
      end_time: '2026-12-12T19:00:00+05:30',
      reason: 'Practice',
    }),
  ])[0];

  it('leaves out the times when only the reason changed, and the reason when only times did', () => {
    expect(
      editChanges(group, { start: '18:00', end: '19:00', reason: ' Varsity practice ' }),
    ).toEqual({
      reason: 'Varsity practice',
    });
    expect(editChanges(group, { start: '18:00', end: '19:30', reason: 'Practice' })).toEqual({
      end_time: '19:30',
    });
    expect(editChanges(group, { start: '17:00', end: '19:30', reason: 'Practice\u200b' })).toEqual({
      start_time: '17:00',
      end_time: '19:30',
    });
    expect(editChanges(group, { start: '18:00', end: '19:00', reason: 'Practice' })).toEqual({});
  });
});
