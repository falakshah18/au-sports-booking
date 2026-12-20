import { describe, expect, it } from 'vitest';
import type { SlotState } from '@/lib/api/types';
import { SLOT_KEY, SLOT_STYLES, slotAccessibleName, slotStatus } from './slotStatus';

const STATES: SlotState[] = ['open', 'last', 'full', 'mine', 'blocked', 'limit', 'past'];

describe('slotStatus', () => {
  it.each([
    ['open', 'open', 'Free', 'book the whole court', true],
    ['last', 'open', 'Free', 'book the whole court', true],
    ['full', 'full', 'Booked', 'by someone else', false],
    ['mine', 'mine', 'Yours', null, true],
    ['blocked', 'blocked', 'Closed', null, false],
    ['limit', 'limit', 'Limit reached', "you've used your bookings for today", false],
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
  it('joins time, text, context and extra words, skipping blanks', () => {
    expect(slotAccessibleName('2:00 PM', slotStatus({ state: 'open' }), 'Court 1')).toBe(
      '2:00 PM, Free, Court 1, book the whole court',
    );
    expect(slotAccessibleName('2:00 PM', slotStatus({ state: 'past' }))).toBe('2:00 PM, Over');
  });

  it('puts the court before the state in a court cell, the order they are drawn (WCAG 2.5.3)', () => {
    expect(slotAccessibleName('2:00 PM', slotStatus({ state: 'open' }), 'Court 1', 'court')).toBe(
      '2:00 PM, Court 1, Free, book the whole court',
    );
    expect(
      slotAccessibleName(
        '2:00 PM',
        slotStatus({ state: 'blocked', blockReason: 'Practice' }),
        'Court 1',
        'court',
      ),
    ).toBe('2:00 PM, Court 1, Closed · Practice');
  });
});

describe('SLOT_KEY', () => {
  it('lists the states in board order with plain labels', () => {
    expect(SLOT_KEY.map((k) => [k.display, k.label, k.meaning])).toEqual([
      ['open', 'Free', 'tap to book the whole court'],
      ['mine', 'Yours', 'you booked it'],
      ['full', 'Booked', 'someone else has it'],
      ['blocked', 'Closed', 'by the sports office (reason shown)'],
      ['limit', 'Limit reached', "you've used today's bookings"],
      ['past', 'Over', 'the time has passed'],
    ]);
  });

  it('every key entry has a slot style', () => {
    for (const k of SLOT_KEY) expect(SLOT_STYLES[k.display]).toBeTruthy();
  });

  it('never mentions spots or counts', () => {
    for (const k of SLOT_KEY) expect(`${k.label} ${k.meaning}`).not.toMatch(/spot|\d/i);
  });
});
