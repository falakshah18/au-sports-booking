import { screen, waitFor, within } from '@testing-library/react';

/*
 * Test helpers for Book a court. Every screen shows the courts × times board (courts as rows,
 * hours across, past hours folded behind "Earlier"). A slot is a button named "4:00 PM, Avl,
 * Court 1, book the whole court": the time (the column head), the word drawn in the cell, the
 * court (the row head) and what tapping does.
 */

/** "4:00 PM, Avl, Court 1, book the whole court" (an available slot's accessible name). */
export const freeCell = (time: string, court: string) =>
  `${time}, Avl, ${court}, book the whole court`;

/** "4:00 PM, Booked, Court 1, by someone else" */
export const bookedCell = (time: string, court: string) =>
  `${time}, Booked, ${court}, by someone else`;

/** A slot cell on the board, by its full accessible name. */
export function findSlotCell(name: string | RegExp) {
  return screen.findByRole('button', { name });
}

/** The board of a sport ("Badminton: courts and times. …"). */
export function findBoard(sport = 'Badminton') {
  return screen.findByRole('table', { name: new RegExp(`^${escape(sport)}: courts and times`) });
}

/** A sport tile ("Badminton", then "15 Avl" under it). */
export function sportTile(name: string) {
  return within(screen.getByRole('group', { name: 'Sport' })).getByRole('button', {
    name: new RegExp(`^${escape(name)}`),
  });
}

/** The confirm sheet's one button ("Book Court 1, 4–5 PM"). */
export function bookButton(dialog: HTMLElement) {
  return within(dialog).getByRole('button', { name: /^Book / });
}

/** Answer the mandatory "How many people are coming with you?" question inside the sheet. */
export async function answerCompanions(
  user: { type: (el: HTMLElement, text: string) => Promise<void> },
  dialog: HTMLElement,
  value = '0',
) {
  const input = within(dialog).getByLabelText('How many people are coming with you?');
  await user.type(input, value);
  await waitFor(() => {
    if ((bookButton(dialog) as HTMLButtonElement).disabled)
      throw new Error('Book is not enabled yet');
  });
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An element whose whole text is `text` (for lines with bold parts, like the quota line "1 left
 * today" or the venue line's "5 courts · 15 Avl"). Paragraphs by default.
 */
export function byWholeText(text: string | RegExp, tag = 'P') {
  return (_content: string, element: Element | null) => {
    if (element?.tagName !== tag) return false;
    const whole = element.textContent ?? '';
    return typeof text === 'string' ? whole === text : text.test(whole);
  };
}
