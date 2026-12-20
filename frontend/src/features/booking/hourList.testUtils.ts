import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/*
 * Test helpers for the AU Native time list (phones): court cells only exist inside the open hour,
 * so a test opens the hour first ("4:00 PM, 2 of 4 courts free"), then finds the court.
 */

type Clicker = { click: (element: Element) => Promise<void> };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The row button of an hour ("4:00 PM"); its name ends in "… free". */
export function findHourRow(time: string) {
  return screen.findByRole('button', { name: new RegExp(`^${escape(time)}, .* free$`) });
}

/** Open the hour (if it is not open yet) and return its row button. */
export async function openHour(time: string, user: Clicker = userEvent) {
  const row = await findHourRow(time);
  if (row.getAttribute('aria-expanded') !== 'true') await user.click(row);
  return row;
}

/** Find a court cell by its full name ("4:00 PM, Free, Court 1, book the whole court"). */
export async function findCourtCell(name: string, user: Clicker = userEvent) {
  await openHour(name.split(',')[0], user);
  return screen.findByRole('button', { name });
}

/** A paragraph whose whole text is `text` (for lines with bold parts, like the quota line). */
export function byWholeText(text: string | RegExp) {
  return (_content: string, element: Element | null) => {
    if (element?.tagName !== 'P') return false;
    const whole = element.textContent ?? '';
    return typeof text === 'string' ? whole === text : text.test(whole);
  };
}
