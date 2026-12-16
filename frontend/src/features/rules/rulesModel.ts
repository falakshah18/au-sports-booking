/** Rules & regulations editor (R3, #89): the text a Super admin types, as the API's list of rules. */
import { cleanName } from '@/lib/text';

export const RULE_MAX_LENGTH = 500;
export const RULES_MAX_COUNT = 40;

/** Embeddings, overrides and isolates, refused by the API (backend `_DIRECTION_CONTROLS`). */
const DIRECTION_CONTROL = /[\u202a-\u202e\u2066-\u2069]/u;
/** Control characters (a tab, a bell …) and lone surrogates, also refused by the API. */
const NOT_PLAIN_TEXT = /[\p{Cc}\p{Cs}]/u;

/**
 * One rule per line, each as the API stores it (backend `clean_rule`): composed (NFC) and trimmed
 * of spaces and invisible characters (zero-width spaces, BOM …) at both ends; blank lines dropped.
 */
export function rulesFromText(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => cleanName(line))
    .filter((line) => line.length > 0);
}

export function textFromRules(rules: readonly string[]): string {
  return rules.join('\n');
}

/** The sentence to show beside the editor, or null when the text can be published. */
export function rulesProblem(rules: readonly string[]): string | null {
  if (rules.length === 0) return 'Write at least one rule.';
  if (rules.length > RULES_MAX_COUNT) return `Keep to ${RULES_MAX_COUNT} rules or fewer.`;
  const odd = rules.findIndex((rule) => DIRECTION_CONTROL.test(rule) || NOT_PLAIN_TEXT.test(rule));
  if (odd >= 0) {
    return `Rule ${odd + 1} has a hidden character that is not plain text (such as a tab). Retype that rule.`;
  }
  const long = rules.findIndex((rule) => [...rule].length > RULE_MAX_LENGTH);
  if (long >= 0) {
    return `Rule ${long + 1} is too long. Keep each rule to ${RULE_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

/**
 * `rules` without any exact copy of a locked rule (the eligibility rule, decided 16 Dec 2026):
 * the API leaves them out too and always puts the locked rules first.
 */
export function withoutLocked(rules: readonly string[], locked: readonly string[]): string[] {
  return rules.filter((rule) => !locked.includes(rule));
}

export function sameRules(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((rule, index) => rule === b[index]);
}
