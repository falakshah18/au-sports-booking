import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/client';
import type { Block } from '@/lib/api/types';
import {
  blockErrorText,
  canPreview,
  compactHhmmRange,
  compactRange,
  courtsLabel,
  groupBlocks,
  initialDraft,
  lastAllowedDay,
  listShortDates,
  longShortDate,
  namesPhrase,
  bookersPhrase,
  seriesLimitLabel,
  shortName,
  targetsFor,
  toBlockInput,
  validateDraft,
  weekdayOf,
  weekdaysPhrase,
  type BlockDraft,
  type BlockRules,
} from './blockModel';

const RULES: BlockRules = {
  today: '2026-12-11',
  maxSeriesDays: 183,
  granularity: 15,
  opening: '08:00',
  closing: '21:00',
};

const draft = (over: Partial<BlockDraft> = {}): BlockDraft => ({
  ...initialDraft(RULES),
  start: '16:00',
  end: '17:00',
  venueIds: [2, 1],
  reason: ' Practice ',
  ...over,
});

describe('weekdays and dates', () => {
  it('reads weekdays in IST (0 = Monday)', () => {
    expect(weekdayOf('2026-12-11')).toBe(4);
    expect(weekdayOf('2026-12-14')).toBe(0);
    expect(weekdayOf('2026-12-13')).toBe(6);
  });

  it('phrases weekday sets plainly', () => {
    expect(weekdaysPhrase([0, 1, 2, 3, 4, 5, 6])).toBe('every day');
    expect(weekdaysPhrase([4, 3, 2, 1, 0])).toBe('weekdays');
    expect(weekdaysPhrase([4, 0, 2, 0])).toBe('Mon, Wed and Fri');
    expect(weekdaysPhrase([5])).toBe('Sat');
    expect(weekdaysPhrase([])).toBe('');
  });

  it('lists dates compactly, grouping by month and summarising long lists', () => {
    expect(longShortDate('2027-04-30')).toBe('30 Apr 2027');
    expect(listShortDates(['2026-12-19', '2026-12-15', '2026-12-17'])).toBe('15, 17 and 19 Dec');
    expect(listShortDates(['2027-01-02', '2026-12-30'])).toBe('30 Dec and 2 Jan');
    expect(listShortDates(['2026-12-15'])).toBe('15 Dec');
    expect(listShortDates([])).toBe('');
    const many = Array.from(
      { length: 8 },
      (_, i) => `2026-12-${String(15 + i * 2).padStart(2, '0')}`,
    );
    expect(listShortDates(many)).toBe('8 days between 15 Dec and 29 Dec');
  });

  it('writes series limits in months, weeks or days', () => {
    expect(seriesLimitLabel(183)).toBe('6 months');
    expect(seriesLimitLabel(28)).toBe('4 weeks');
    expect(seriesLimitLabel(10)).toBe('10 days');
  });
});

describe('names and ranges', () => {
  it('shortens names to "First L." and joins them', () => {
    expect(shortName('Aarav Patel')).toBe('Aarav P.');
    expect(shortName('  Neha  Sharma ')).toBe('Neha S.');
    expect(shortName('Sonia')).toBe('Sonia');
    expect(namesPhrase(['Aarav Patel'])).toBe('Aarav P.');
    expect(namesPhrase(['Aarav Patel', 'Neha Sharma'])).toBe('Aarav P. and Neha S.');
    expect(namesPhrase(['A B', 'C D', 'E F', 'G H', 'I J'])).toBe('A B., C D., E F. and 2 more');
    expect(namesPhrase([])).toBe('');
  });

  it('bookersPhrase says (staff) after a staff booking only (open item 35)', () => {
    const b = (student_name: string, booked_by_staff = false) => ({
      student_name,
      booked_by_staff,
    });
    expect(bookersPhrase([b('Aarav Patel'), b('Ravi Kumar', true)])).toBe(
      'Aarav P. and Ravi K. (staff)',
    );
    expect(bookersPhrase([b('Ravi Kumar', true), b('Ravi Kumar', true)])).toBe('Ravi K. (staff)');
    expect(bookersPhrase([b('A B'), b('C D'), b('E F', true), b('G H')])).toBe(
      'A B., C D., E F. (staff) and 1 more',
    );
    expect(bookersPhrase([])).toBe('');
  });

  it('never cuts an emoji or astral letter in half in a short name', () => {
    expect(shortName('Riya 😀Shah')).toBe('Riya 😀.');
    expect(shortName('Kabir 𝒵eta')).toBe('Kabir 𝒵.');
  });

  it('writes one AM/PM when both ends share it', () => {
    expect(compactRange('2026-12-11T16:00:00+05:30', '2026-12-11T18:00:00+05:30')).toBe(
      '4:00 – 6:00 PM',
    );
    expect(compactHhmmRange('11:00', '13:00')).toBe('11:00 AM – 1:00 PM');
  });
});

describe('the block draft', () => {
  // The server's time (IST); the server's today is Friday 11 Dec.
  const at = (hhmm: string, date = '2026-12-11') => `${date}T${hhmm}:00+05:30`;
  const times = (d: BlockDraft) => `${d.firstDay} ${d.start}–${d.end}`;

  it('pre-fills the next whole hour that has not started yet today, one hour long', () => {
    expect(initialDraft(RULES, at('12:20'))).toMatchObject({
      firstDay: '2026-12-11',
      start: '13:00',
      end: '14:00',
      repeat: false,
      weekdays: [4],
      until: '2027-01-07',
    });
    // The hour that starts right now has started: the next one.
    expect(times(initialDraft(RULES, at('12:00')))).toBe('2026-12-11 13:00–14:00');
    expect(times(initialDraft(RULES, at('08:00')))).toBe('2026-12-11 09:00–10:00');
    expect(times(initialDraft(RULES, at('19:59')))).toBe('2026-12-11 20:00–21:00');
    // Seconds don't matter: 12:59:59 is still before 13:00.
    expect(times(initialDraft(RULES, '2026-12-11T12:59:59+05:30'))).toBe('2026-12-11 13:00–14:00');
    // The server sends UTC or IST; both are read in IST.
    expect(times(initialDraft(RULES, '2026-12-11T06:50:00Z'))).toBe('2026-12-11 13:00–14:00');
  });

  it('before opening, starts today at opening time', () => {
    expect(times(initialDraft(RULES, at('06:30')))).toBe('2026-12-11 08:00–09:00');
    expect(times(initialDraft(RULES, at('07:59')))).toBe('2026-12-11 08:00–09:00');
    // IST midnight: 18:30 UTC on 10 Dec is 00:00 on 11 Dec in IST.
    expect(times(initialDraft(RULES, '2026-12-10T18:30:00Z'))).toBe('2026-12-11 08:00–09:00');
  });

  it('starts tomorrow at opening time once no full hour is left before closing', () => {
    expect(initialDraft(RULES, at('20:01'))).toMatchObject({
      firstDay: '2026-12-12',
      start: '08:00',
      end: '09:00',
      weekdays: [5],
      until: '2027-01-08',
    });
    expect(times(initialDraft(RULES, at('20:00')))).toBe('2026-12-12 08:00–09:00');
    expect(times(initialDraft(RULES, at('21:00')))).toBe('2026-12-12 08:00–09:00');
    expect(times(initialDraft(RULES, at('23:59')))).toBe('2026-12-12 08:00–09:00');
    // One minute before IST midnight is still the 11th: tomorrow is the 12th.
    expect(times(initialDraft(RULES, '2026-12-11T18:29:00Z'))).toBe('2026-12-12 08:00–09:00');
  });

  it('uses the real opening hours, also when they are not on the hour', () => {
    const halfPast = { ...RULES, opening: '08:30', closing: '20:30' };
    expect(times(initialDraft(halfPast, at('07:00')))).toBe('2026-12-11 08:30–09:30');
    expect(times(initialDraft(halfPast, at('08:40')))).toBe('2026-12-11 09:00–10:00');
    expect(times(initialDraft(halfPast, at('18:59')))).toBe('2026-12-11 19:00–20:00');
    // 20:00–21:00 would run past 20:30: no whole hour is left today.
    expect(times(initialDraft(halfPast, at('19:00')))).toBe('2026-12-12 08:30–09:30');
    const late = { ...RULES, opening: '17:00', closing: '22:00' };
    expect(times(initialDraft(late, at('12:20')))).toBe('2026-12-11 17:00–18:00');
    expect(times(initialDraft(late, at('20:45')))).toBe('2026-12-11 21:00–22:00');
    expect(times(initialDraft(late, at('21:00')))).toBe('2026-12-12 17:00–18:00');
  });

  it('fills the whole day when the courts are open for less than an hour', () => {
    const short = { ...RULES, opening: '06:00', closing: '06:30' };
    expect(times(initialDraft(short, at('05:10')))).toBe('2026-12-11 06:00–06:30');
    expect(times(initialDraft(short, at('06:10')))).toBe('2026-12-12 06:00–06:30');
  });

  it("goes by the server's today when the clock is on another day", () => {
    // A clock behind the server's today (or none yet): today at opening time.
    expect(times(initialDraft(RULES, at('19:00', '2026-12-10')))).toBe('2026-12-11 08:00–09:00');
    expect(times(initialDraft(RULES))).toBe('2026-12-11 08:00–09:00');
    // A clock ahead of it: every hour of the server's today has passed.
    expect(times(initialDraft(RULES, at('09:00', '2026-12-12')))).toBe('2026-12-12 08:00–09:00');
  });

  it('validates every field with a plain sentence', () => {
    expect(validateDraft(draft(), RULES)).toEqual({});
    const errors = validateDraft(
      draft({ venueIds: [], firstDay: '2026-12-10', start: '17:00', end: '16:00', reason: '  ' }),
      RULES,
    );
    expect(errors).toEqual({
      courts: 'Pick at least one court.',
      firstDay: "The first day can't be in the past.",
      times: 'The end time must be after the start time.',
      reason: 'Write the reason students will see.',
    });
    expect(validateDraft(draft({ start: '16:00', end: '16:00' }), RULES).times).toBe(
      'The end time must be after the start time.',
    );
    expect(validateDraft(draft({ start: '16:05', end: '17:00' }), RULES).times).toBe(
      'Use 15-minute steps (for example 4:00 or 4:15).',
    );
    expect(validateDraft(draft({ start: '', end: '17:00' }), RULES).times).toBe(
      'Pick a start and an end time.',
    );
    expect(validateDraft(draft({ firstDay: '' }), RULES).firstDay).toBe('Pick the first day.');
  });

  it('checks repeats: weekdays, last day order and the series limit (inclusive)', () => {
    const repeat = (over: Partial<BlockDraft>) =>
      validateDraft(draft({ repeat: true, ...over }), RULES);
    expect(repeat({ weekdays: [] }).weekdays).toBe('Pick at least one day of the week.');
    expect(repeat({ until: '' }).until).toBe('Pick the last day.');
    expect(repeat({ until: '2026-12-10' }).until).toBe('The last day must be after the first day.');
    // Raters, 22 Dec 2026: the same rule as the API (api-design.md): the last day may be up to
    // maxSeriesDays (183) days after the first. 182 and 183 days after are fine, 184 is not.
    expect(lastAllowedDay({ firstDay: '2026-12-11' }, RULES)).toBe('2027-06-12');
    expect(repeat({ until: '2027-06-11' }).until).toBeUndefined(); // 182 days after
    expect(repeat({ until: '2027-06-12' }).until).toBeUndefined(); // 183 days after
    expect(repeat({ until: '2027-06-13' }).until).toBe(
      'Up to 6 months ahead. Pick an earlier day.',
    ); // 184 days after
  });

  it('can preview without a reason but not without courts or times', () => {
    expect(canPreview(validateDraft(draft({ reason: '' }), RULES))).toBe(true);
    expect(canPreview(validateDraft(draft({ venueIds: [] }), RULES))).toBe(false);
  });

  it('builds the API body: sorted courts, trimmed reason, dates or a recurrence', () => {
    expect(toBlockInput(draft())).toEqual({
      venue_ids: [1, 2],
      start_time: '16:00',
      end_time: '17:00',
      reason: 'Practice',
      dates: ['2026-12-11'],
    });
    expect(toBlockInput(draft({ repeat: true, weekdays: [4, 0], until: '2027-01-07' }))).toEqual({
      venue_ids: [1, 2],
      start_time: '16:00',
      end_time: '17:00',
      reason: 'Practice',
      recurrence: { weekdays: [0, 4], from_date: '2026-12-11', to_date: '2027-01-07' },
    });
  });
});

const row = (over: Partial<Block>): Block => ({
  id: 'b1',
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

describe('grouping blocks into cards', () => {
  const series = [
    row({
      id: 's1',
      recurrence_group_id: 'g',
      block_date: '2026-12-14',
      start_time: '2026-12-14T18:00:00+05:30',
      end_time: '2026-12-14T19:00:00+05:30',
      students_notified: 2,
    }),
    row({ id: 's2', recurrence_group_id: 'g', venue_id: 2, venue_name: 'Court 2' }),
    row({ id: 's3', recurrence_group_id: 'g', students_notified: 1 }),
    // One day of the series moved to another time: its own card.
    row({
      id: 's4',
      recurrence_group_id: 'g',
      block_date: '2026-12-16',
      start_time: '2026-12-16T17:00:00+05:30',
      end_time: '2026-12-16T18:00:00+05:30',
    }),
    row({
      id: 'one',
      venue_id: 7,
      venue_name: 'Table 1',
      sport_name: 'Table tennis',
      block_date: '2026-12-12',
      start_time: '2026-12-12T09:00:00+05:30',
      end_time: '2026-12-12T10:00:00+05:30',
      reason: 'Repair',
    }),
  ];

  it('groups by series + time + reason and sorts cards by their first row', () => {
    const groups = groupBlocks(series);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([
      ['s3', 's2', 's1'],
      ['one'],
      ['s4'],
    ]);
    const [main, single] = groups;
    expect(main).toMatchObject({
      dates: ['2026-12-11', '2026-12-14'],
      start: '18:00',
      end: '19:00',
      isSeries: true,
      weekdays: [0, 4],
      until: '2026-12-14',
      cancelledStudents: 3,
    });
    expect(main.nextRows.map((r) => r.id)).toEqual(['s3', 's2']);
    expect(courtsLabel(main.courts)).toBe('Badminton · Court 1, Court 2');
    expect(single).toMatchObject({ isSeries: false, cancelledStudents: 0 });
    expect(courtsLabel([...main.courts, ...single.courts])).toBe(
      'Badminton · Court 1, Court 2 · Table tennis · Table 1',
    );
    expect(groupBlocks([])).toEqual([]);
  });

  it('targets the right rows for "this day" vs "the whole series"', () => {
    const [main, single] = groupBlocks(series);
    // s4 (16 Dec, 5-6 PM) is a day of the same series on its own card: "Every day on this card"
    // is this card's rows; only "The whole series" sends the series (round 5).
    expect(targetsFor(main, 'series')).toEqual({ ids: ['s3'], scope: 'series' });
    expect(targetsFor(main, 'all')).toEqual({ ids: ['s3', 's2', 's1'], scope: 'single' });
    expect(targetsFor(main, 'day')).toEqual({ ids: ['s3', 's2'], scope: 'single' });
    expect(targetsFor(single, 'day')).toEqual({ ids: ['one'], scope: 'single' });
  });
});

describe('blockErrorText', () => {
  it("words an overlap with the documented sentence and keeps the server's detail for ranges", () => {
    const overlap = new ApiError(
      409,
      'SLOT_UNAVAILABLE',
      'This overlaps another block on the same court.',
    );
    expect(blockErrorText(overlap)).toBe(
      'This overlaps another block on the same court. Change the time or edit that block.',
    );
    expect(blockErrorText(new ApiError(400, 'INVALID_BLOCK_RANGE', 'Up to 183 days.'))).toBe(
      'Up to 183 days.',
    );
  });

  it('uses the standard copy for anything else', () => {
    expect(blockErrorText(new ApiError(403, 'FORBIDDEN_ROLE', 'nope'))).toBe(
      "You don't have access to this. Ask a Super admin if something needs fixing.",
    );
    expect(blockErrorText(new ApiError(0, 'NETWORK_ERROR', ''))).toBe(
      "We couldn't reach the server. Check your connection and try again.",
    );
  });
});
