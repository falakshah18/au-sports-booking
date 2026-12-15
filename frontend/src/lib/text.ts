/**
 * Text that staff type and students read, checked the way the API checks it (backend
 * `app/schemas/admin_users.py` `clean_reason` / `visible_length`, and `app/schemas/setup.py`
 * `_clean_name`). Lengths are counted in characters (Unicode code points), like Python's `len()`
 * and PostgreSQL's `char_length`, never in UTF-16 units: an emoji counts once.
 */

/** Each run of these becomes one space (backend `_LINE_BREAKS_AND_TABS`). */
const SPACING_CONTROLS = new Set([
  '\t',
  '\n',
  '\v',
  '\f',
  '\r',
  '\u001c',
  '\u001d',
  '\u001e',
  '\u001f',
  '\u0085',
  // Line and paragraph separators (backend folds them too).
  '\u2028',
  '\u2029',
]);
/** Embeddings, overrides and isolates: they can make text display backwards, so they go. */
const DIRECTION_CONTROL = /[\u202a-\u202e\u2066-\u2069]/u;
/** Letters and marks that draw nothing (backend `BLANK_CHARACTERS`). */
const BLANK_CHARACTERS = new Set(['\u034f', '\u115f', '\u1160', '\u2800', '\u3164', '\uffa0']);

/** Format characters (zero-width spaces and joiners, BOM, soft hyphen …) and blank letters. */
export function isInvisible(ch: string): boolean {
  return /\p{Cf}/u.test(ch) || BLANK_CHARACTERS.has(ch);
}

const trimmable = (ch: string) => /\s/u.test(ch) || isInvisible(ch);

/** `chars` without the spaces and invisible characters at both ends. */
function trimChars(chars: string[]): string {
  let start = 0;
  let end = chars.length;
  while (start < end && trimmable(chars[start])) start++;
  while (end > start && trimmable(chars[end - 1])) end--;
  return chars.slice(start, end).join('');
}

/**
 * A reason exactly as the API stores it (backend `clean_reason`): runs of line breaks and tabs
 * become one space, direction controls and other control characters are removed, then spaces and
 * invisible characters are trimmed from both ends. Joiners inside the text are kept, because
 * Gujarati, Hindi and emoji need them.
 */
export function cleanReason(text: string): string {
  const out: string[] = [];
  let inSpacingRun = false;
  for (const ch of text) {
    if (SPACING_CONTROLS.has(ch)) {
      if (!inSpacingRun) out.push(' ');
      inSpacingRun = true;
      continue;
    }
    inSpacingRun = false;
    if (DIRECTION_CONTROL.test(ch) || /\p{Cc}/u.test(ch)) continue;
    out.push(ch);
  }
  return trimChars(out);
}

/** Characters the student can see (spaces count, invisible ones don't), counted like Python. */
export function visibleLength(text: string): number {
  let count = 0;
  for (const ch of text) if (!isInvisible(ch)) count++;
  return count;
}

/** Characters (code points) in `text`, as Python's `len()` counts them: an emoji is one. */
export function charLength(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** A lone UTF-16 surrogate: it can't be stored as UTF-8 text, so the API refuses it. */
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * A sport or court name as the API stores it (backend `_clean_name`): composed (NFC) and trimmed
 * of spaces and invisible characters at both ends. Case and inner spacing are kept.
 */
export function cleanName(text: string): string {
  return trimChars([...text.normalize('NFC')]);
}

/**
 * What is wrong with a sport, court or programme name, in the API's words, or null when it would be accepted
 * (backend `_clean_name`): direction controls, control characters and lone surrogates are refused
 * (never removed), and the cleaned name must be 1 to `max` characters.
 */
export function nameProblem(
  text: string,
  max: number,
  noun: 'sport' | 'court' | 'programme',
): string | null {
  if ([...text].some((ch) => DIRECTION_CONTROL.test(ch) || LONE_SURROGATE.test(ch))) {
    return 'Write the name as plain text.';
  }
  const name = cleanName(text);
  if ([...name].some((ch) => /\p{Cc}/u.test(ch))) return 'Write the name as plain text.';
  if (!name) return `Give the ${noun} a name.`;
  if (charLength(name) > max) return `Keep the ${noun} name to ${max} characters or fewer.`;
  return null;
}

/**
 * The key two sport, court or programme names are compared by (backend `program_name_key`):
 * compatibility forms folded (NFKC), case folded, invisible characters left out and every run of
 * spaces counted as one. Equal keys are the same name (`409 DUPLICATE_RESOURCE`).
 *
 * JavaScript has no full case folding: `toLowerCase()` plus the German sharp s covers what the
 * mock data needs (`Straße` = `STRASSE`).
 */
export function nameKey(text: string): string {
  const folded = text.normalize('NFKC').toLowerCase().replace(/ß/gu, 'ss').normalize('NFKC');
  return [...folded]
    .filter((ch) => !isInvisible(ch))
    .join('')
    .split(/\s+/u)
    .filter(Boolean)
    .join(' ');
}
