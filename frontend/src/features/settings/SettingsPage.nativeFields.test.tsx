import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * QA 25 Dec 2026. The layout and the ring are checked in real browsers by
 * e2e/super-admin-native-fields.spec.ts (WebKit at 393 px and 200% text; Chromium's AM/PM part);
 * these keep the classes that do it from being dropped.
 * - F-06: "to" and the closing time may shrink to the row (iPhone Safari draws a time field about
 *   410 px wide at 200% text, and the page scrolled sideways).
 * - F-10: the time fields' ring is on `:focus-within` (Chromium matches neither `:focus` nor
 *   `:focus-visible` on the field while its AM/PM part has focus), from one rule in index.css for
 *   every native date and time field (src/styles/nativeFieldFocus.test.ts): they stay native time
 *   fields, with no ring of their own.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe('Booking rules: the opening hours row', () => {
  it('lets "to" and the closing time shrink to the row (F-06)', async () => {
    renderApp('/admin/settings', { persona: 'super_admin' });
    const closing = await screen.findByLabelText('Courts close at');
    const pair = closing.parentElement!;
    expect(pair).toHaveTextContent(/^to/);
    expect(pair).toHaveClass('inline-flex', 'min-w-0', 'max-w-full');
    expect(closing).toHaveClass('min-w-0', 'max-w-full');
  });

  it('gives both time fields the focus ring on every part (F-10)', async () => {
    renderApp('/admin/settings', { persona: 'super_admin' });
    for (const label of ['Courts are open from', 'Courts close at']) {
      const field = await screen.findByLabelText(label);
      expect(field).toHaveAttribute('type', 'time');
      expect(field.className).not.toMatch(/focus-within:|outline-(none|hidden|0)\b/);
    }
  });
});
