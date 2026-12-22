import { describe, expect, it } from 'vitest';
import { parseValidityMonths, VALIDITY_RANGE_ERROR } from './validityMonths';

describe('parseValidityMonths', () => {
  it.each([
    ['1', 1],
    ['6', 6],
    ['7', 7],
    ['60', 60],
    ['007', 7],
    ['060', 60],
  ])('reads %j as %s', (text, months) => {
    expect(parseValidityMonths(text)).toBe(months);
  });

  it.each([
    '',
    '0',
    '00',
    '61',
    '100',
    '0061',
    '999999',
    '-3',
    '+6',
    '2.5',
    '6.0',
    '1e1',
    ' 6',
    '6 ',
    '6 months',
    'six',
    '０６',
    '٦',
    'NaN',
    'Infinity',
    '0x6',
  ])('refuses %j', (text) => {
    expect(parseValidityMonths(text)).toBeNull();
  });

  it('says the same range as the API', () => {
    expect(VALIDITY_RANGE_ERROR).toBe('Approved access must last 1 to 60 months.');
  });
});
