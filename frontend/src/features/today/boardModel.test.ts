import { describe, expect, it } from 'vitest';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import {
  CANCEL_REASON_MAX_LENGTH,
  CANCEL_REASON_MIN_LENGTH,
  boardColumns,
  booker,
  cellAccessibleName,
  OUTSIDE_HOURS_LABEL,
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
  validCancelReason,
} from './boardModel';

const at = (hhmm: string) => `2026-12-11T${hhmm}:00+05:30`;
const ms = (hhmm: string) => Date.parse(at(hhmm));

function player(overrides: Partial<RosterPlayer> = {}): RosterPlayer {
  return {
    booking_id: 'b1',
    user_id: 'u1',
    full_name: 'Ananya Rao',
    initials: 'AR',
    spot_no: 1,
    player_count: null,
    email: 'ananya.rao@ahduni.edu.in',
    created_at: at('10:00'),
    booked_by_staff: false,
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
    is_now: false,
    is_past: false,
    outside_hours: false,
    players: [],
    ...overrides,
  };
}

const court = (slots: RosterSlot[], name = 'Court 1'): RosterCourt => ({
  venue_id: 1,
  venue_name: name,
  sport_id: 1,
  sport_name: 'Badminton',
  capacity: 1,
  is_active: true,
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
      'Badminton Court 1, 2 PM (now): Avl',
    );
    const booked = slot('14:00', '15:00', {
      booked_count: 1,
      players: [player({ full_name: 'Aisha Verma' })],
    });
    expect(cellAccessibleName(c, booked, false)).toBe(
      'Badminton Court 1, 2 PM: Aisha V., booked by Aisha Verma',
    );
    expect(cellAccessibleName(c, slot('18:00', '19:00', { block_reason: 'Practice' }), false)).toBe(
      'Badminton Court 1, 6 PM: Closed, Practice',
    );
    expect(cellAccessibleName(c, slot('16:00', '17:00'), false, true)).toBe(
      'Badminton Court 1, 4 PM: Not booked',
    );
    expect(cellAccessibleName(c, booked, false)).not.toMatch(/player|of 1|spot/i);
  });

  it("says in words when a booking was kept outside today's hours (#190)", () => {
    const kept = slot('19:00', '20:00', {
      outside_hours: true,
      booked_count: 1,
      spots_left: 0,
      players: [player({ full_name: 'Ananya Rao' })],
    });
    expect(cellAccessibleName(court([]), kept, false)).toBe(
      'Badminton Court 1, 7 PM: Ananya R. Outside hours, booked by Ananya Rao',
    );
    expect(OUTSIDE_HOURS_LABEL).toBe("Outside today's hours");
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
    expect(courtLabel({ sport_name: 'Table tennis', venue_name: 'Table 2' })).toBe(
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

describe('the staff cancel reason (R1, H22: 5 to 500 characters the student can see)', () => {
  it('matches the API limits', () => {
    expect(CANCEL_REASON_MIN_LENGTH).toBe(5);
    expect(CANCEL_REASON_MAX_LENGTH).toBe(500);
  });

  it('refuses fewer than 5 visible characters, however many invisible ones pad it', () => {
    expect(validCancelReason('abcd')).toBeNull();
    expect(validCancelReason('')).toBeNull();
    expect(validCancelReason('     ')).toBeNull();
    expect(validCancelReason('  ab\u200b\u200bcd  ')).toBeNull();
    expect(validCancelReason('\u200b\u200c\u200d\u2060\ufeff\u200b\u200c')).toBeNull();
    expect(validCancelReason('\u2800\u3164\u115f\u1160\uffa0\u034f')).toBeNull(); // blank letters
    expect(validCancelReason('\u202e\u202eab')).toBeNull();
    expect(validCancelReason('a\u0000b\u0007c\u0008d')).toBeNull(); // control characters go
  });

  it('cleans it like the API: line breaks to one space, direction controls out, ends trimmed', () => {
    expect(validCancelReason('  Court\n\nlights\tbroken \u200b')).toBe('Court lights broken');
    expect(validCancelReason('\u202eRain on court')).toBe('Rain on court');
    expect(validCancelReason('abcde')).toBe('abcde');
  });

  it('keeps joiners inside the text (Gujarati, Hindi, emoji) and counts them like Python', () => {
    // Family emoji: 3 people joined by 2 ZWJs = 5 code points, 3 visible.
    const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
    expect(validCancelReason(family)).toBeNull(); // 3 visible
    expect(validCancelReason(`${family}ab`)).toBe(`${family}ab`); // 5 visible, joiners kept
    expect(validCancelReason('ક્ષમા કરો')).toBe('ક્ષમા કરો');
    expect(validCancelReason('क्षमा करें')).toBe('क्षमा करें');
  });

  it('allows 500 characters in all and refuses 501, counting emoji as one each', () => {
    expect(validCancelReason('x'.repeat(500))).toBe('x'.repeat(500));
    expect(validCancelReason('x'.repeat(501))).toBeNull();
    // 500 code points that are 1,000 UTF-16 units: the API (Python len) allows them.
    const emoji = '\u{1F3F8}'.repeat(500);
    expect(validCancelReason(emoji)).toBe(emoji);
    expect(validCancelReason(`${emoji}x`)).toBeNull();
    // Joiners count towards the 500 (they are characters), not towards the 5.
    const joined = `${'a\u200d'.repeat(250)}`;
    expect(validCancelReason(joined)).toBe(joined.slice(0, -1)); // the end joiner is trimmed: 499
    expect(validCancelReason(`${joined}b`)).toBeNull(); // 501 in all, joiners included
  });
});
