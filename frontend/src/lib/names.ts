/**
 * Direction controls (embeddings, overrides, isolates): the set the API removes from names at
 * sign-in and from every reason (decision E2, #92). Inside a sentence ("Rejected. Riya will get
 * an email.") U+202E would show the rest of it backwards. Names stored before the API cleaned
 * them can still hold them, so the name helpers drop them too. The plain marks U+200E / U+200F
 * and joiners stay.
 */
const DIRECTION_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/gu;

export function withoutDirectionControls(text: string): string {
  return text.replace(DIRECTION_CONTROLS, '');
}

/** The first word of a name, for sentences ("Riya will get an email."). */
export function firstName(fullName: string): string {
  const name = withoutDirectionControls(fullName);
  return name.trim().split(/\s+/)[0] || name;
}
