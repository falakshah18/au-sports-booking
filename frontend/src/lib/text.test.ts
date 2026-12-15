import { describe, expect, it } from 'vitest';
import { charLength, cleanName, nameKey, nameProblem } from './text';

describe('charLength counts characters like Python, not UTF-16 units', () => {
  it('counts an emoji once and a joined emoji by its code points', () => {
    expect(charLength('')).toBe(0);
    expect(charLength('abc')).toBe(3);
    expect(charLength('🎾')).toBe(1);
    expect('🎾'.length).toBe(2);
    expect(charLength('👨\u200d👩')).toBe(3);
  });
});

describe('cleanName / nameProblem follow the API (backend _clean_name)', () => {
  it('composes and trims spaces and invisible characters at both ends, keeping the inside', () => {
    expect(cleanName('  \u200bCourt\u00a0 3\u2060 ')).toBe('Court\u00a0 3');
    expect(cleanName('Cafe\u0301')).toBe('Caf\u00e9');
  });

  it('refuses direction controls, control characters and lone surrogates as not plain text', () => {
    for (const name of ['Court \u202e2', '\u2066Court\u2069', 'Court\u0007', 'Court \ud800']) {
      expect(nameProblem(name, 60, 'court')).toBe('Write the name as plain text.');
    }
  });

  it('needs a visible name and counts the limit in characters after trimming', () => {
    expect(nameProblem('   \u200b', 60, 'court')).toBe('Give the court a name.');
    expect(nameProblem(`  ${'a'.repeat(60)}  `, 60, 'court')).toBeNull();
    expect(nameProblem('a'.repeat(61), 60, 'court')).toBe(
      'Keep the court name to 60 characters or fewer.',
    );
    expect(nameProblem('🏸'.repeat(50), 50, 'sport')).toBeNull();
    expect(nameProblem('ملعب ٢', 60, 'court')).toBeNull();
  });
});

describe('nameKey compares names like the API (program_name_key)', () => {
  it('folds case, compatibility forms, invisible characters and runs of spaces', () => {
    const key = nameKey('Court 3');
    for (const same of ['court 3', 'COURT  3', 'Ｃｏｕｒｔ 3', 'Court\u200b 3', ' Court\u00a03 ']) {
      expect(nameKey(same)).toBe(key);
    }
    expect(nameKey('Straße')).toBe(nameKey('STRASSE'));
    expect(nameKey('Court 4')).not.toBe(key);
    // Look-alike letters from other scripts are not folded (Cyrillic С).
    expect(nameKey('\u0421ourt 3')).not.toBe(key);
  });
});
