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

/** No rule is locked since #291 (19 Dec 2026, #89), as in backend/app/services/terms.py. */
describe('the default rules', () => {
  afterEach(() => resetMockTerms());

  it('carry the Sports Handbook 2026-27 rules (21 Dec 2026) and no alumni sentence', () => {
    expect(MOCK_TERMS.version).toBe('2026-12-21');
    expect(MOCK_TERMS.rules).toHaveLength(13);
    expect(MOCK_TERMS.rules[0]).toBe(
      'Sports facilities are for current Ahmedabad University students and employees only. You can book once your ID check is approved. Outsiders are not allowed in the sports complex.',
    );
    expect(MOCK_TERMS.rules).toContain(
      'Arrive on time. If you cannot come, cancel in the app so that others can use the court.',
    );
    expect(MOCK_TERMS.rules).toContain(
      'Liquor, cigarettes, drugs and other intoxicants are prohibited in the sports complex.',
    );
    expect(MOCK_TERMS.rules.at(-1)).toBe(
      'You accept these terms each time you send your ID card photos, including when you renew.',
    );
    expect(MOCK_TERMS.rules.some((rule) => /alumni/i.test(rule))).toBe(false);
    // The University is never "AU" where students read it (owner, 22 Dec 2026).
    expect(MOCK_TERMS.rules.some((rule) => /\bAU\b/.test(rule))).toBe(false);
    // Plain text, one sentence or more each, no list markers or HTML.
    for (const rule of MOCK_TERMS.rules) {
      expect(rule).toMatch(/^[A-Z].*[.]$/);
      expect(rule).not.toMatch(/[<>]|^\s*[-*\d]/);
    }
  });

  it('lock nothing: every rule is editable and published as sent', () => {
    expect(MOCK_LOCKED_RULES).toEqual([]);
    expect(adminMockTerms().locked_rules).toEqual([]);
    expect(adminMockTerms().rules).toEqual(MOCK_TERMS.rules);

    publishMockTerms(['Be kind.'], 'Meera', new Date('2026-12-15T05:00:00Z'));

    expect(currentMockTerms().rules).toEqual(['Be kind.']);
    expect(adminMockTerms().rules).toEqual(['Be kind.']);
  });
});
