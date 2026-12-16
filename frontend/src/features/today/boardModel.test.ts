import { describe, expect, it } from 'vitest';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import {
  boardColumns,
  booker,
  cellAccessibleName,
  cellKind,
  courtLabel,
  currentColumnIndex,
  firstName,
  firstOpenColumnIndex,
  isPast,
  isRunning,
  lowerFirstChar,
  sameSlot,
  shortName,
  slotTimeLine,
  slotTiming,
} from './boardModel';

const at = (hhmm: string) => `2026-12-11T${hhmm}:00+05:30`;
const ms = (hhmm: string) => Date.parse(at(hhmm));

function player(overrides: Partial<RosterPlayer> = {}): RosterPlayer {
  return {
    booking_id: 'b1',
    user_id: 'u1',
    full_name: 'Ananya Rao',
    email: 'ananya.rao@ahduni.edu.in',
    created_at: at('10:00'),
    ...overrides,
  };
}

function slot(start: string, end: string, overrides: Partial<RosterSlot> = {}): RosterSlot {
  return {
    start: at(start),
    end: at(end),
    capacity: 1,
    booked_count: 0,
    spots_left: 1,
    block_reason: null,
    players: [],
    ...overrides,
  };
}

const court = (slots: RosterSlot[], name = 'Court 1'): RosterCourt => ({
  venue_id: 1,
  name,
  sport_id: 1,
  sport_name: 'Badminton',
  capacity: 1,
  slots,
});

describe('board columns', () => {
  it('merges slot times across courts, earliest first, comparing instants not strings', () => {
    const columns = boardColumns([
      court([slot('15:00', '16:00'), slot('14:00', '15:00')]),
      // Same instant as 14:00 IST, written in UTC.
      court([{ ...slot('14:00', '15:00'), start: '2026-12-11T08:30:00Z' }, slot('19:10', '20:00')]),
    ]);
    expect(columns.map((c) => c.start)).toEqual([at('14:00'), at('15:00'), at('19:10')]);
    expect(boardColumns([])).toEqual([]);
  });

  it('finds the running column and the first that has not ended', () => {
    const columns = boardColumns([court([slot('08:00', '09:00'), slot('09:00', '10:00')])]);
    expect(currentColumnIndex(columns, ms('07:59'))).toBe(-1);
    expect(currentColumnIndex(columns, ms('08:00'))).toBe(0);
    expect(currentColumnIndex(columns, ms('09:00'))).toBe(1); // end is exclusive
    expect(currentColumnIndex(columns, ms('10:00'))).toBe(-1);
    expect(firstOpenColumnIndex(columns, ms('07:00'))).toBe(0);
    expect(firstOpenColumnIndex(columns, ms('09:59'))).toBe(1);
    expect(firstOpenColumnIndex(columns, ms('10:00'))).toBe(2); // day over
  });

  it('compares selections by instant', () => {
    expect(sameSlot({ venueId: 1, start: at('14:00') }, 1, '2026-12-11T08:30:00Z')).toBe(true);
    expect(sameSlot({ venueId: 2, start: at('14:00') }, 1, at('14:00'))).toBe(false);
    expect(sameSlot(null, 1, at('14:00'))).toBe(false);
  });
});

describe('cells (one booking is the whole court)', () => {
  it('classifies closed > booked > free', () => {
    // A closed court stays closed even if someone had booked it before it was closed.
    expect(
      cellKind(slot('14:00', '15:00', { block_reason: 'Practice', players: [player()] })),
    ).toBe('closed');
    expect(cellKind(slot('14:00', '15:00', { booked_count: 1, players: [player()] }))).toBe(
      'booked',
    );
    expect(cellKind(slot('14:00', '15:00'))).toBe('free');
  });

  it('finds the one student who booked the court', () => {
    expect(booker(slot('14:00', '15:00'))).toBeNull();
    const aisha = player({ full_name: 'Aisha Verma' });
    expect(booker(slot('14:00', '15:00', { players: [aisha] }))).toBe(aisha);
  });

  it('names each cell in words for screen readers, without player counts', () => {
    const c = court([]);
    expect(cellAccessibleName(c, slot('14:00', '15:00'), true)).toBe(
      'Badminton Court 1, 2 PM (now): free',
    );
    const booked = slot('14:00', '15:00', {
      booked_count: 1,
      players: [player({ full_name: 'Aisha Verma' })],
    });
    expect(cellAccessibleName(c, booked, false)).toBe(
      'Badminton Court 1, 2 PM: booked by Aisha Verma',
    );
    expect(cellAccessibleName(c, slot('18:00', '19:00', { block_reason: 'Practice' }), false)).toBe(
      'Badminton Court 1, 6 PM: closed, Practice',
    );
    expect(cellAccessibleName(c, booked, false)).not.toMatch(/player|of 1|spot/i);
  });
});

describe('timing (server clock)', () => {
  const s = slot('14:00', '15:00');

  it('says when the slot starts, runs or ended', () => {
    expect(slotTiming(s, ms('12:00'))).toBe('starts at 2:00 PM');
    expect(slotTiming(s, ms('13:20'))).toBe('starts in 40 min');
    expect(slotTiming(s, Date.parse('2026-12-11T13:59:50+05:30'))).toBe('starts in 1 min');
    expect(slotTiming(s, ms('14:00'))).toBe('started just now');
    expect(slotTiming(s, ms('14:20'))).toBe('started 20 min ago');
    expect(slotTiming(s, ms('15:00'))).toBe('ended at 3:00 PM');
    expect(isRunning(s, ms('14:59'))).toBe(true);
    expect(isRunning(s, ms('15:00'))).toBe(false);
    expect(isPast(s, ms('15:00'))).toBe(true);
    expect(isPast(s, ms('14:59'))).toBe(false);
  });

  it('puts the time range in front of the timing', () => {
    expect(slotTimeLine(s, ms('14:20'))).toMatch(/started 20 min ago$/);
    expect(slotTimeLine(s, ms('14:20'))).toMatch(/2:00/);
  });
});

describe('labels', () => {
  it('writes courts plainly', () => {
    expect(courtLabel({ sport_name: 'Table tennis', name: 'Table 2' })).toBe(
      'Table tennis · Table 2',
    );
  });

  it('shortens names for a board cell', () => {
    expect(shortName('Aisha Verma')).toBe('Aisha V.');
    expect(shortName('  Zainab   Ali  Khan ')).toBe('Zainab K.');
    expect(shortName('Madonna')).toBe('Madonna');
    expect(shortName('आरव पटेल')).toBe('आरव प.');
  });

  it('copes with unusual names', () => {
    expect(firstName('  Zainab   Khan ')).toBe('Zainab');
    expect(firstName('   ')).toBe('   ');
    expect(firstName('आरव पटेल')).toBe('आरव');
    expect(lowerFirstChar('Practice')).toBe('practice');
    expect(lowerFirstChar('')).toBe('');
    expect(lowerFirstChar('🏸 Match')).toBe('🏸 Match');
  });
});
