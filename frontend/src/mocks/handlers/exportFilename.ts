/**
 * The download's file name, as the API builds it (backend `services/spreadsheets.py`
 * `export_filename`): "ahmedabad-university-sports-<kind>_<from>_<to>.<ext>", or "_from-<date>",
 * "_until-<date>" and "_all-dates" for an open range (never "AU" alone, never a literal
 * "start_end"; raters, 22 Dec 2026).
 */
export function exportFilename(
  kind: 'history' | 'activity',
  from: string | null | undefined,
  to: string | null | undefined,
  format: string,
): string {
  const range =
    from && to ? `${from}_${to}` : from ? `from-${from}` : to ? `until-${to}` : 'all-dates';
  return `ahmedabad-university-sports-${kind}_${range}.${format}`;
}
