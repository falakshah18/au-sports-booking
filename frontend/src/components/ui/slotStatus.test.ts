import { describe, expect, it } from 'vitest';
import type { SlotState } from '@/lib/api/types';
import { SLOT_KEY, SLOT_STYLES, slotAccessibleName, slotStatus } from './slotStatus';

const STATES: SlotState[] = ['open', 'last', 'full', 'mine', 'blocked', 'limit', 'past'];

describe('slotStatus', () => {
  it.each([
    ['open', 'open', 'Avl', 'book the whole court', true],
    ['last', 'open', 'Avl', 'book the whole court', true],
    ['full', 'full', 'Booked', 'by someone else', false],
    ['mine', 'mine', 'Yours', null, true],
    ['blocked', 'blocked', 'Closed', null, false],
    [
      'limit',
      'limit',
      'Limit reached',
      "you've used your bookings for this sport on this day",
      false,
    ],
    ['past', 'past', 'Over', null, false],
  ] as const)('%s → %s "%s"', (state, display, text, srExtra, actionable) => {
    const s = slotStatus({ state });
    expect(s.display).toBe(display);
    expect(s.text).toBe(text);
    expect(s.srExtra).toBe(srExtra);
    expect(s.actionable).toBe(actionable);
  });

  it('`last` is exactly the same as `open` (no last-spot wording)', () => {
    expect(slotStatus({ state: 'last' })).toEqual(slotStatus({ state: 'open' }));
    expect(slotStatus({ state: 'last', selected: true })).toEqual(
      slotStatus({ state: 'open', selected: true }),
    );
  });

  it('blocked shows the reason when there is one ("Closed · Practice")', () => {
    const s = slotStatus({ state: 'blocked', blockReason: 'Tournament' });
    expect(s.text).toBe('Closed · Tournament');
    expect(s.srExtra).toBeNull();
  });

  it('blank block reason falls back to "Closed"', () => {
    expect(slotStatus({ state: 'blocked', blockReason: '' }).text).toBe('Closed');
    expect(slotStatus({ state: 'blocked', blockReason: null }).text).toBe('Closed');
  });

  it('a reason of only spaces or line breaks reads "Closed", and a padded one is trimmed', () => {
    expect(slotStatus({ state: 'blocked', blockReason: '   ' }).text).toBe('Closed');
    expect(slotStatus({ state: 'blocked', blockReason: '\n\t ' }).text).toBe('Closed');
    expect(slotStatus({ state: 'blocked', blockReason: '  Practice \n' }).text).toBe(
      'Closed · Practice',
    );
  });

  it('selected only applies to bookable slots', () => {
    expect(slotStatus({ state: 'open', selected: true })).toMatchObject({
      display: 'selected',
      text: 'Selected',
      srExtra: null,
      actionable: true,
    });
    expect(slotStatus({ state: 'full', selected: true }).display).toBe('full');
    expect(slotStatus({ state: 'mine', selected: true }).display).toBe('mine');
    expect(slotStatus({ state: 'past', selected: true }).display).toBe('past');
  });

  it.each(STATES)('%s never talks about spots or counts', (state) => {
    for (const selected of [false, true]) {
      const s = slotStatus({ state, selected });
      const words = `${s.text} ${s.srExtra ?? ''}`;
      expect(words).not.toMatch(/spot|left|last|\d/i);
    }
  });
});

describe('slotAccessibleName', () => {
  it('joins time, the visible word, the court and what tapping does, skipping blanks', () => {
    expect(slotAccessibleName('2:00 PM', slotStatus({ state: 'open' }), 'Court 1')).toBe(
      '2:00 PM, Avl, Court 1, book the whole court',
    );
    expect(slotAccessibleName('2:00 PM', slotStatus({ state: 'past' }))).toBe('2:00 PM, Over');
    expect(
      slotAccessibleName(
        '2:00 PM',
        slotStatus({ state: 'blocked', blockReason: 'Practice' }),
        'Court 1',
      ),
    ).toBe('2:00 PM, Closed · Practice, Court 1');
  });

  it('takes no layout variant: the board is the only time view', () => {
    expect(slotAccessibleName).toHaveLength(3);
  });
});

describe('SLOT_KEY', () => {
  it('lists the states in board order with plain labels', () => {
    expect(SLOT_KEY.map((k) => [k.display, k.label, k.meaning])).toEqual([
      ['open', 'Available', 'book it for the whole hour'],
      ['mine', 'Yours', 'you booked it'],
      ['full', 'Booked', 'someone else has it'],
      ['blocked', 'Closed', 'closed by the Sports Office, with the reason'],
      ['limit', 'Limit reached', "you've used that day's bookings for the sport"],
      ['past', 'Over', 'the time has passed'],
    ]);
  });

  it('every key entry has a slot style', () => {
    for (const k of SLOT_KEY) expect(SLOT_STYLES[k.display]).toBeTruthy();
  });

  it('never says "AU": the office is the Sports Office of Ahmedabad University', () => {
    for (const k of SLOT_KEY) expect(`${k.label} ${k.meaning}`).not.toMatch(/\bAU\b/);
  });
});

describe('SLOT_STYLES (21 Dec look)', () => {
  it('boxes only Avl: a white box with a light border', () => {
    expect(SLOT_STYLES.open).toMatch(/\bbg-white\b/);
    expect(SLOT_STYLES.open).toMatch(/\bborder-line-strong\b/);
    for (const state of ['full', 'blocked', 'past', 'limit'] as const) {
      expect(SLOT_STYLES[state]).toMatch(/\bborder-transparent\b/);
      expect(SLOT_STYLES[state]).toMatch(/\bbg-transparent\b/);
    }
  });

  it('fills Yours with ink and Selected with AU Red', () => {
    expect(SLOT_STYLES.mine).toMatch(/\bbg-ink\b.*\btext-white\b/);
    expect(SLOT_STYLES.selected).toMatch(/\bbg-au-red\b.*\btext-white\b/);
  });

  it('never mentions spots or counts', () => {
    for (const k of SLOT_KEY) expect(`${k.label} ${k.meaning}`).not.toMatch(/spot|\d/i);
  });
});
