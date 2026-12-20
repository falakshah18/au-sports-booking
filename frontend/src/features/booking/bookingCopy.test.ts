import { describe, expect, it } from 'vitest';
import { confirmQuotaSentence, ordinal, sheetDay, successDay, successLine } from './bookingCopy';
import type { QuotaSummary } from './bookingUtils';

const quota = (over: Partial<QuotaSummary> = {}): QuotaSummary => ({
  limit: 2,
  remaining: 2,
  scope: 'per_sport',
  usedUp: false,
  ...over,
});

describe('sheetDay / successDay (SPEC §6)', () => {
  it('writes today, tomorrow and yesterday with the date, in IST', () => {
    expect(sheetDay('2026-12-19', '2026-12-19')).toBe('Today, Sat 19 Dec');
    expect(sheetDay('2026-12-20', '2026-12-19')).toBe('Tomorrow, Sun 20 Dec');
    expect(sheetDay('2026-12-18', '2026-12-19')).toBe('Yesterday, Fri 18 Dec');
    expect(successDay('2026-12-19', '2026-12-19')).toBe('Today, Saturday 19 Dec');
  });

  it('writes other days without a comma, and works before the server clock is known', () => {
    expect(sheetDay('2026-12-21', '2026-12-19')).toBe('Mon 21 Dec');
    expect(successDay('2026-12-21', '2026-12-19')).toBe('Monday 21 Dec');
    expect(sheetDay('2026-12-19', undefined)).toBe('Sat 19 Dec');
  });

  it('crosses month and year ends', () => {
    expect(sheetDay('2027-01-01', '2026-12-31')).toBe('Tomorrow, Fri 1 Jan');
  });
});

describe('ordinal', () => {
  it.each([
    [1, 'first'],
    [2, 'second'],
    [3, 'third'],
    [10, 'tenth'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [23, '23rd'],
    [111, '111th'],
  ])('%i → %s', (n, word) => expect(ordinal(n)).toBe(word));
});

describe('confirmQuotaSentence (SPEC §4.6)', () => {
  it('says the second of two uses the last one', () => {
    expect(confirmQuotaSentence(quota({ remaining: 1 }), 'today')).toBe(
      'This is your second booking today, so it uses the last one.',
    );
  });

  it('uses the real limit, not a hard-coded 2', () => {
    expect(confirmQuotaSentence(quota({ limit: 3, remaining: 1 }), 'today')).toBe(
      'This is your third booking today, so it uses the last one.',
    );
    expect(confirmQuotaSentence(quota({ limit: 3, remaining: 3 }), 'today')).toBe(
      'This uses 1 of your 3 bookings today.',
    );
  });

  it('says "1 of your 2" with bookings to spare, and keeps the day phrase', () => {
    expect(confirmQuotaSentence(quota(), 'today')).toBe('This uses 1 of your 2 bookings today.');
    expect(confirmQuotaSentence(quota({ remaining: 1 }), 'on Mon, 21 Dec')).toBe(
      'This is your second booking on Mon, 21 Dec, so it uses the last one.',
    );
  });

  it('writes a limit of one in the singular', () => {
    expect(confirmQuotaSentence(quota({ limit: 1, remaining: 1 }), 'today')).toBe(
      'This uses your 1 booking today.',
    );
  });

  it('keeps "on this court" for per-court quotas and never claims the last one there', () => {
    expect(confirmQuotaSentence(quota({ scope: 'per_court', remaining: 1 }), 'today')).toBe(
      'This uses 1 of your 2 bookings on this court today.',
    );
    expect(
      confirmQuotaSentence(quota({ scope: 'per_court', limit: 1, remaining: 1 }), 'today'),
    ).toBe('This uses your 1 booking on this court today.');
  });

  it('says nothing without a quota or with a limit that makes no sense', () => {
    expect(confirmQuotaSentence(null, 'today')).toBeNull();
    expect(confirmQuotaSentence(quota({ limit: 0 }), 'today')).toBeNull();
    expect(confirmQuotaSentence(quota({ limit: Number.NaN }), 'today')).toBeNull();
  });
});

describe('successLine (SPEC §4.7)', () => {
  it('says only that the court is yours when the count is unknown', () => {
    expect(successLine(undefined, 2, 'today')).toBe('The whole court is yours.');
    expect(successLine(null, null, 'today')).toBe('The whole court is yours.');
    expect(successLine(-1, 2, 'today')).toBe('The whole court is yours.');
    expect(successLine(1.5, 2, 'today')).toBe('The whole court is yours.');
  });

  it('names the booking when none are left', () => {
    expect(successLine(0, 2, 'today')).toBe(
      'The whole court is yours. That was your second booking today.',
    );
    expect(successLine(0, 4, 'today')).toBe(
      'The whole court is yours. That was your fourth booking today.',
    );
    expect(successLine(0, 1, 'today')).toBe(
      'The whole court is yours. That was your only booking today.',
    );
    expect(successLine(0, undefined, 'on Mon, 21 Dec')).toBe(
      'The whole court is yours. That was your last booking on Mon, 21 Dec.',
    );
  });

  it('says how many are left otherwise', () => {
    expect(successLine(1, 2, 'today')).toBe('The whole court is yours. You can book 1 more today.');
    expect(successLine(3, undefined, 'today')).toBe(
      'The whole court is yours. You can book 3 more today.',
    );
  });
});
