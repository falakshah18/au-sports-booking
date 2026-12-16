import { afterEach, describe, expect, it } from 'vitest';
import {
  adminMockTerms,
  currentMockTerms,
  MOCK_LOCKED_RULES,
  MOCK_TERMS,
  publishMockTerms,
  resetMockTerms,
} from './terms';

/** The mock numbers versions like `next_version` (backend/app/services/admin_terms.py). */
describe('publishMockTerms', () => {
  afterEach(() => resetMockTerms());

  it('numbers every later publication of the same IST day and never repeats a version', () => {
    const at = new Date('2026-12-15T05:00:00Z');
    const versions = [1, 2, 3, 4].map((n) => publishMockTerms([`Rule ${n}.`], 'Meera', at).version);
    expect(versions).toEqual(['2026-12-15', '2026-12-15.2', '2026-12-15.3', '2026-12-15.4']);
    expect(currentMockTerms().rules).toEqual([...MOCK_LOCKED_RULES, 'Rule 4.']);
  });

  it('dates the version in IST, not UTC', () => {
    // 00:30 IST on 16 Dec is still 15 Dec in UTC.
    expect(publishMockTerms(['A.'], null, new Date('2026-12-15T19:00:00Z')).version).toBe(
      '2026-12-16',
    );
    // 23:59 IST on 15 Dec.
    resetMockTerms();
    expect(publishMockTerms(['A.'], null, new Date('2026-12-15T18:29:00Z')).version).toBe(
      '2026-12-15',
    );
  });

  it('never reuses the built-in version', () => {
    const builtInDay = new Date(`${MOCK_TERMS.version}T06:00:00Z`);
    expect(publishMockTerms(['A.'], null, builtInDay).version).toBe(`${MOCK_TERMS.version}.2`);
    expect(adminMockTerms().published_by_name).toBeNull();
  });
});

/** The eligibility rule is locked (decided 16 Dec 2026, #89), as in backend/app/services/terms.py. */
describe('the locked eligibility rule', () => {
  afterEach(() => resetMockTerms());

  it('is the R3 sentence word for word, and part of the built-in rules', () => {
    expect(MOCK_LOCKED_RULES).toEqual([
      'Alumni, past students and past faculty are not allowed to play; outside members and family are not allowed to play.',
    ]);
    expect(MOCK_TERMS.rules).toContain(MOCK_LOCKED_RULES[0]);
  });

  it('is kept apart from the editable rules and published first', () => {
    expect(adminMockTerms().locked_rules).toEqual(MOCK_LOCKED_RULES);
    expect(adminMockTerms().rules).not.toContain(MOCK_LOCKED_RULES[0]);
    expect(adminMockTerms().rules).toHaveLength(MOCK_TERMS.rules.length - 1);

    publishMockTerms(['Be kind.'], 'Meera', new Date('2026-12-15T05:00:00Z'));

    expect(currentMockTerms().rules).toEqual([...MOCK_LOCKED_RULES, 'Be kind.']);
    expect(adminMockTerms().rules).toEqual(['Be kind.']);
    expect(adminMockTerms().locked_rules).toEqual(MOCK_LOCKED_RULES);
  });
});
