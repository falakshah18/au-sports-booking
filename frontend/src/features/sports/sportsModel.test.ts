import { describe, expect, it } from 'vitest';
import {
  cleanSportName,
  countChange,
  courtNamesPhrase,
  isValidCourtCount,
  MAX_COURTS,
  previewSentence,
  sortedCourtNames,
  sportNameProblem,
} from './sportsModel';

describe('sport names (as the API checks them)', () => {
  it('cleans spaces and invisible characters', () => {
    expect(cleanSportName('\u200b  Table   tennis \u200b')).toBe('Table tennis');
  });

  it.each([
    ['', true],
    ['   ', true],
    ['\u200b\u2060', true],
    ['x'.repeat(51), true],
    ['Sp\u043ert', true], // Latin mixed with Cyrillic
    ['Sp\u03bfrt', true], // Latin mixed with Greek
    ['Bad\u202eminton', true],
    ['x'.repeat(50), false],
    ['\u0424\u0443\u0442\u0431\u043e\u043b', false], // all Cyrillic is fine
    ['Squash', false],
    ['Table tennis', false],
    // Raters, 22 Dec 2026: at least one letter, in any script.
    ['\u{1f3be}\u{1f3be}', true],
    ['123', true],
    ['\u0967\u0968', true],
    ['3x3 Basketball', false],
    ['Archery \u{1f3f9}', false],
    ['\u0ab8\u0acd\u0a95\u0acd\u0ab5\u0acb\u0ab6', false],
  ])('%j is refused: %s', (name, refused) => {
    expect(sportNameProblem(name) !== null).toBe(refused);
  });
});

describe('court counts', () => {
  it('accepts whole numbers from 1 to the maximum only', () => {
    expect(MAX_COURTS).toBe(20);
    for (const ok of [1, 4, 20]) expect(isValidCourtCount(ok)).toBe(true);
    for (const bad of [0, -1, 21, 2.5, NaN, Infinity, '3', null, undefined]) {
      expect(isValidCourtCount(bad)).toBe(false);
    }
  });

  it('says whether saving a number adds, retires or does nothing', () => {
    expect(countChange({ court_count: 4 }, 4)).toBe('none');
    expect(countChange({ court_count: 4 }, 5)).toBe('add');
    expect(countChange({ court_count: 4 }, 3)).toBe('retire');
  });

  it('names courts the way the emails do', () => {
    expect(courtNamesPhrase(['Court 2'])).toBe('Court 2');
    expect(courtNamesPhrase(['Court 3', 'Court 4'])).toBe('Court 3 and Court 4');
    expect(courtNamesPhrase(['A 1', 'A 2', 'A 3'])).toBe('A 1, A 2 and A 3');
    expect(courtNamesPhrase(['Court 1', 'Court 2', 'Court 3', 'Court 4', 'Court 5'])).toBe(
      'Court 1, Court 2 and 3 other courts',
    );
  });

  it('sorts listed courts by number, not as text', () => {
    expect(
      sortedCourtNames([{ name: 'Court 10' }, { name: 'Court 9' }, { name: 'Court 2' }]),
    ).toEqual(['Court 2', 'Court 9', 'Court 10']);
  });
});

describe('the confirm sentence', () => {
  const preview = (bookings: number, students: number) => ({
    affected_bookings_count: bookings,
    affected_students_count: students,
    courts: [],
    bookings: [],
  });

  it('counts bookings and students, singular and plural', () => {
    expect(previewSentence(preview(1, 1), { kind: 'sport', name: 'Squash' })).toBe(
      'Closing Squash cancels 1 booking and emails that student.',
    );
    expect(previewSentence(preview(5, 3), { kind: 'courts', names: ['Court 3', 'Court 4'] })).toBe(
      'Retiring Court 3 and Court 4 cancels 5 bookings and emails those 3 students.',
    );
  });

  it('says nothing is cancelled when nobody has booked', () => {
    expect(previewSentence(preview(0, 0), { kind: 'courts', names: ['Court 4'] })).toBe(
      'Nobody has a booking to come on Court 4, so no bookings are cancelled.',
    );
  });
});
