/**
 * Whether keyboard focus is nowhere the admin chose (review of #354, round 3): on <body>, on an
 * element that has left the page (the decided student's panel), or on the page heading, where a
 * closing sheet puts it when the control that opened it is gone (useFocusTrap). Focus that
 * follows a decision moves only then: never out of the search box or the list, where the next
 * letters would land on the next student's panel as A and R shortcuts.
 */
export function focusWasLost(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) return true;
  return active === document.getElementById('main')?.querySelector('h1');
}

/**
 * The focus ring of the browser's own date field, on `:focus-within`: on some parts of a time or
 * date field Chromium matches neither `:focus` nor `:focus-visible` on the field, so it had no
 * ring there (QA 25 Dec 2026, F-10). The same 3 px blue ring as every other control.
 */
export const NATIVE_FIELD_FOCUS =
  'focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-blue focus-within:outline-solid';
