import { describe, expect, it } from 'vitest';
import {
  RULE_MAX_LENGTH,
  RULES_MAX_COUNT,
  rulesFromText,
  rulesProblem,
  sameRules,
  textFromRules,
} from './rulesModel';

describe('rulesModel', () => {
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
