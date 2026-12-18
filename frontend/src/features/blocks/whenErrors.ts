import type { DraftErrors } from './blockModel';

/** DOM ids of the "When?" controls, so an error summary can link to them. */
export const WHEN_IDS = {
  firstDay: 'block-first-day',
  start: 'block-start',
  end: 'block-end',
  weekdays: 'block-weekdays',
  until: 'block-until',
} as const;

/** The "When?" problems as error-summary items, in page order. */
export function whenErrorItems(errors: DraftErrors): { id: string; message: string }[] {
  const pairs: [string, string | undefined][] = [
    [WHEN_IDS.firstDay, errors.firstDay],
    [WHEN_IDS.start, errors.times],
    [WHEN_IDS.weekdays, errors.weekdays],
    [WHEN_IDS.until, errors.until],
  ];
  return pairs.flatMap(([id, message]) => (message ? [{ id, message }] : []));
}
