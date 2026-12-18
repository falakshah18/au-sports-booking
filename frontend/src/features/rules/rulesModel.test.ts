import { describe, expect, it } from 'vitest';
import {
  RULE_MAX_LENGTH,
  RULES_MAX_COUNT,
  rulesFromText,
  rulesProblem,
  sameRules,
  textFromRules,
  withoutLocked,
} from './rulesModel';

describe('rulesModel', () => {
  it('leaves out a typed copy of a locked rule, like the API (16 Dec 2026)', () => {
    const locked = ['Keep the court clean.'];
    expect(withoutLocked(['Be kind.', 'Keep the court clean.', 'Wear kit.'], locked)).toEqual([
      'Be kind.',
      'Wear kit.',
    ]);
    // Only the exact sentence: a changed copy is an ordinary rule.
    expect(withoutLocked(['Keep the court clean'], locked)).toEqual(['Keep the court clean']);
  });

  it('reads one rule per line, trimmed, without blank lines', () => {
    expect(rulesFromText('  Wear sportswear. \r\n\n\n Bring your ID.\n   \n')).toEqual([
      'Wear sportswear.',
      'Bring your ID.',
    ]);
  });

  it('round-trips a list of rules', () => {
    const rules = ['One.', 'Two.'];
    expect(rulesFromText(textFromRules(rules))).toEqual(rules);
  });

  it('refuses an empty list, too many rules and a rule over the limit', () => {
    expect(rulesProblem([])).toBe('Write at least one rule.');
    expect(rulesProblem(Array<string>(RULES_MAX_COUNT + 1).fill('Rule.'))).toMatch(/40 rules/);
    expect(rulesProblem(['ok', 'x'.repeat(RULE_MAX_LENGTH + 1)])).toMatch(/Rule 2 is too long/);
    expect(rulesProblem(['x'.repeat(RULE_MAX_LENGTH)])).toBeNull();
  });

  it('counts characters, not UTF-16 units, like the API', () => {
    expect(rulesProblem(['\u{1F3F8}'.repeat(RULE_MAX_LENGTH)])).toBeNull();
  });

  it('compares lists in order', () => {
    expect(sameRules(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameRules(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameRules(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('rulesModel matches what the API accepts (POST /admin/terms clean_rule)', () => {
  it('trims invisible characters at the ends, as the API does, so a blank line stays blank', () => {
    expect(rulesFromText('\u200bWear sportswear.\ufeff\n\u200b\n\u00a0')).toEqual([
      'Wear sportswear.',
    ]);
  });

  it('names the rule that has a tab, control or direction character the API refuses', () => {
    expect(rulesProblem(['Fine.', '1.\tWear sportswear.'])).toBe(
      'Rule 2 has a hidden character that is not plain text (such as a tab). Retype that rule.',
    );
    expect(rulesProblem(['a\u0007b'])).toMatch(/^Rule 1 has a hidden character/);
    expect(rulesProblem(['a\u202eb'])).toMatch(/^Rule 1 has a hidden character/);
    expect(rulesProblem(['a\u2066b\u2069'])).toMatch(/^Rule 1 has a hidden character/);
    expect(rulesProblem(['a\ud800b'])).toMatch(/^Rule 1 has a hidden character/);
  });

  it('keeps right-to-left text, emoji and direction marks, which the API accepts', () => {
    expect(rulesProblem(['لا يُسمح للخريجين باللعب.', 'שחקנים\u200f בלבד.', '🏸 Play fair.'])).toBe(
      null,
    );
  });
});
