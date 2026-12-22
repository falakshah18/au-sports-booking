/**
 * "Approved access renews every [ ] months" on Booking rules (a number box since 22 Dec 2026).
 * ADR-012: the same 1-60 the API (`settings_rules.IntRule(1, 60)`) and the database CHECK allow.
 */
export const VALIDITY_MIN = 1;
export const VALIDITY_MAX = 60;
export const VALIDITY_RANGE_ERROR = `Approved access must last ${VALIDITY_MIN} to ${VALIDITY_MAX} months.`;

/**
 * The months typed in the box, or `null` unless the text is only digits and a whole number from
 * 1 to 60: no sign, fraction, exponent, spaces or words. Leading zeros are read as the number.
 */
export function parseValidityMonths(text: string): number | null {
  if (!/^\d{1,3}$/.test(text)) return null;
  const months = Number(text);
  return months >= VALIDITY_MIN && months <= VALIDITY_MAX ? months : null;
}
