/** Rules & regulations editor (R3, #89): the text a Super admin types, as the API's list of rules. */

export const RULE_MAX_LENGTH = 500;
export const RULES_MAX_COUNT = 40;

/** One rule per line; blank lines and spaces around a line are dropped (the API refuses empty rules). */
export function rulesFromText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function textFromRules(rules: readonly string[]): string {
  return rules.join('\n');
}

/** The sentence to show beside the editor, or null when the text can be published. */
export function rulesProblem(rules: readonly string[]): string | null {
  if (rules.length === 0) return 'Write at least one rule.';
  if (rules.length > RULES_MAX_COUNT) return `Keep to ${RULES_MAX_COUNT} rules or fewer.`;
  const long = rules.findIndex((rule) => [...rule].length > RULE_MAX_LENGTH);
  if (long >= 0) {
    return `Rule ${long + 1} is too long. Keep each rule to ${RULE_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

export function sameRules(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((rule, index) => rule === b[index]);
}
