import { describe, expect, it } from 'vitest';
import { firstName as homeFirstName } from '@/features/staff-home/homeCopy';
import { firstName as boardFirstName, playerName } from '@/features/today/boardModel';
import { firstName as idFirstName, studentName } from '@/features/verifications/verificationModel';
import { firstName, withoutDirectionControls } from './names';

/* #92 finding 8: names stored before the API cleaned them can hold direction controls. */
describe('withoutDirectionControls', () => {
  it('removes embeddings, overrides and isolates (U+202A-U+202E, U+2066-U+2069)', () => {
    expect(withoutDirectionControls('\u202aA\u202bB\u202cC\u202dD\u202eE')).toBe('ABCDE');
    expect(withoutDirectionControls('\u2066A\u2067B\u2068C\u2069')).toBe('ABC');
  });

  it('keeps the plain marks U+200E / U+200F, joiners and RTL or Indic letters (as E2 does)', () => {
    expect(withoutDirectionControls('محمد\u200f Patel\u200e')).toBe('محمد\u200f Patel\u200e');
    expect(withoutDirectionControls('ધ્રુવ 👩\u200d💻')).toBe('ધ્રુવ 👩\u200d💻');
  });
});

describe('firstName', () => {
  it.each([homeFirstName, boardFirstName, idFirstName])(
    'is the one shared helper everywhere a name sits in a sentence',
    (helper) => expect(helper).toBe(firstName),
  );

  it('never lets an override reverse the sentence it goes into', () => {
    expect(firstName('\u202eRiya Shah')).toBe('Riya');
    expect(firstName('\u202e Riya')).toBe('Riya');
    expect(`Rejected. ${firstName('Riya\u202e Shah')} will get an email.`).toBe(
      'Rejected. Riya will get an email.',
    );
  });

  it('keeps its old behaviour for ordinary names', () => {
    expect(firstName('  Zainab   Khan ')).toBe('Zainab');
    expect(firstName('आरव पटेल')).toBe('आरव');
    expect(firstName('   ')).toBe('   ');
  });
});

describe('full names on ID checks and Today', () => {
  it('drop direction controls, and fall back when nothing is left', () => {
    expect(studentName({ full_name: '\u202eRiya Shah\u202c', email: 'riya@ahduni.edu.in' })).toBe(
      'Riya Shah',
    );
    expect(studentName({ full_name: '\u202e\u2066', email: 'riya@ahduni.edu.in' })).toBe(
      'riya@ahduni.edu.in',
    );
    expect(playerName({ full_name: 'Riya \u202eShah', initials: 'RS' })).toBe('Riya Shah');
    expect(playerName({ full_name: '\u2066\u2069', initials: 'RS' })).toBe('RS');
    expect(playerName({ full_name: null, initials: 'RS' })).toBe('RS');
  });
});

/* Raters 22 Dec 2026 (admin a11y A17): "Cancel <img's booking?", "Hi @SUM(1,1),". */
describe('firstName — a first word that is not a name', () => {
  it.each([
    ['<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'],
    ['@SUM(1,1) Student', '@SUM(1,1) Student'],
    ['=HYPERLINK("x") Name', '=HYPERLINK("x") Name'],
    ['-2+3 Minus Student', '-2+3 Minus Student'],
  ])('%j reads as the whole name, not a fragment', (name, expected) => {
    expect(firstName(name)).toBe(expected);
  });

  it.each([
    ['Riya Shah', 'Riya'],
    ['محمد عبدالله', 'محمد'],
    ['ધ્રુવ પટેલ', 'ધ્રુવ'],
    ['4ever Young', '4ever'],
    ["O'Brien Kate", "O'Brien"],
  ])('%j still gives the first word %j', (name, expected) => {
    expect(firstName(name)).toBe(expected);
  });
});
