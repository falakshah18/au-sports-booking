import type { Locator, Page } from '@playwright/test';
import { expect } from './test';

/** The last slot of the day: always still ahead while the suite runs (e2e/clock.ts). */
export const LAST_SLOT = '11:00 PM';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A sport's photo tile on Book a court (`SportTiles.tsx`, 21 Dec 2026). Its name is the sport,
 * then "N free" or "None free" once the counts are in (nothing while they load), so "Tennis" never
 * matches "Table tennis".
 */
export function sportTile(page: Page, sport: string): Locator {
  return page
    .getByRole('group', { name: 'Sport' })
    .getByRole('button', { name: new RegExp(`^${escape(sport)}\\s*(\\d+ free|None free)?$`) });
}

/** Picks a sport on Book a court and waits until its tile is the selected one. */
export async function pickSport(page: Page, sport: string): Promise<void> {
  const tile = sportTile(page, sport);
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
}

/**
 * A court's slot on the courts-by-hours board (`CourtsTimesBoard.tsx`, the only time view on every
 * screen since 21 Dec 2026). Its accessible name starts with the time and names the court:
 * "11:00 PM, Free, <court>, …". The state can sit anywhere, so a wording change in it ("Free",
 * "Yours", "Booked") does not break the selector.
 */
export function slotButton(page: Page, court: string, time = LAST_SLOT): Locator {
  return page.getByRole('button', {
    name: new RegExp(`^${escape(time)}, (.*, )?${escape(court)}(,|$)`),
  });
}

/**
 * The slot, drawn and ready to use. The board shows every cell (phones scroll it sideways, and a
 * click scrolls the cell into view), so there is no hour to open first.
 */
export async function showSlot(page: Page, court: string, time = LAST_SLOT): Promise<Locator> {
  const cell = slotButton(page, court, time);
  await expect(cell).toBeVisible();
  return cell;
}

/** The confirm sheet ("Book this court?", eyebrow "Check and confirm"). */
export function confirmSheet(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Book this court?' });
}

/**
 * Fills the required companion count inside the open confirm sheet ("How many people are coming
 * with you?") so the confirm button becomes enabled (#348).
 */
export async function fillCompanions(page: Page, companions = 1): Promise<void> {
  const input = confirmSheet(page).getByLabel('How many people are coming with you?');
  await input.fill(String(companions));
}

/**
 * The confirm sheet's one button, which names the court and the time: "Book Court 2, 6–7 PM", or
 * "Book <court>, 11:00 – 11:59 PM" when the slot does not end on the hour.
 */
export function bookButton(page: Page, court?: string): Locator {
  return confirmSheet(page).getByRole('button', {
    name: new RegExp(`^Book ${court ? escape(court) : '.+'}, \\d`),
  });
}
