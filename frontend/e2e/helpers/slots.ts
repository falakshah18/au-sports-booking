import type { Locator, Page } from '@playwright/test';
import { expect } from './test';

/** The last slot of the day: always still ahead while the suite runs (e2e/clock.ts). */
export const LAST_SLOT = '11:00 PM';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A court's slot on Book a court. Its accessible name starts with the time and names the court:
 * "11:00 PM, Free, <court>, …" on the desktop board, "11:00 PM, <court>, Free, …" in an open hour
 * on phones (WCAG 2.5.3: the visible words in the order they are drawn). The state can sit
 * anywhere, so a wording change in it ("Free", "Yours", "Booked") does not break the selector.
 */
export function slotButton(page: Page, court: string, time = LAST_SLOT): Locator {
  return page.getByRole('button', {
    name: new RegExp(`^${escape(time)}, (.*, )?${escape(court)}(,|$)`),
  });
}

/**
 * The slot, on screen and ready to use. Phones list hours that open in place (AU Native, one open
 * at a time): a court cell only exists once its hour's row ("11:00 PM, 1 of 1 court free"; WebKit
 * puts a space before the comma) is open, so open it if needed. The desktop board shows every cell.
 */
export async function showSlot(page: Page, court: string, time = LAST_SLOT): Promise<Locator> {
  const cell = slotButton(page, court, time);
  const hour = page.getByRole('button', { name: new RegExp(`^${escape(time)} ?, .* free$`) });
  await expect(cell.or(hour).first()).toBeVisible();
  if (!(await cell.isVisible()) && (await hour.getAttribute('aria-expanded')) !== 'true') {
    await hour.click();
  }
  await expect(cell).toBeVisible();
  return cell;
}
