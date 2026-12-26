import type { Page } from '@playwright/test';

/** The indicator of a stop whose ring Google's own sign-in button draws. */
export const GOOGLE_DRAWS_IT = 'Google draws it';

export interface TabStop {
  /** The element, as `tag "name"`. */
  name: string;
  /** How its focus shows: an outline, a box-shadow ring, 'Google draws it', or 'NONE'. */
  indicator: string;
}

/** The focused element and how its focus shows (runs in the page). Null on <body>. */
export function focusedStop(): TabStop | null {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
  const ring = cs.boxShadow && cs.boxShadow !== 'none';
  const name = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
  // Google's sign-in button draws its own ring: focus inside its iframe (Chrome, Edge), or, where
  // FedCM is missing (Firefox), on the transparent div#gsi_*-overlay Google lays over that iframe,
  // which has no outline of its own while the iframe draws a visible ring (T1, live run 25 Dec
  // 2026). Only Google's own elements get this pass: any other iframe, and every element of the
  // app's own, must show its own indicator. (A literal: this runs in the page, so it cannot read
  // GOOGLE_DRAWS_IT.)
  const googleFrame =
    el.tagName === 'IFRAME' &&
    /^https:\/\/accounts\.google\.com\//.test(el.getAttribute('src') ?? '');
  if (googleFrame || el.closest('[id^="gsi_"]')) return { name, indicator: 'Google draws it' };
  return {
    name,
    indicator: outline
      ? `outline ${cs.outlineWidth} ${cs.outlineColor}`
      : ring
        ? `box-shadow`
        : 'NONE',
  };
}

/** Presses Tab up to `max` times and records each stop, until focus leaves or comes round again. */
export async function tabStops(page: Page, max = 12): Promise<TabStop[]> {
  const stops: TabStop[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(focusedStop);
    if (!stop) break;
    if (stops.some((s) => s.name === stop.name)) break;
    stops.push(stop);
  }
  return stops;
}
