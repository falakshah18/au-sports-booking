import { screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * QA 25 Dec 2026, round 2 (f-7): History's column names stick under the staff phone bar from a
 * tablet up to the desktop layout (md to lg). They assumed the bar is 56 px (`--spacing-appbar`),
 * but the bar grows with the text (F-06), so at 200% text it covered their top (32 px of the
 * 88 px bar at 768-1023 px). They now stick under the bar's real height, which the bar publishes
 * as `--staff-appbar-height` (StaffLayout); 56 px and the safe area until it has.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe("History's sticky column names", () => {
  it("stick under the staff phone bar's real height, not a fixed 56 px", async () => {
    renderApp('/admin/history', { persona: 'admin' });
    const table = await screen.findByRole('table', {
      name: /^Bookings (today|this week|this month|in )/,
    });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(5);
    for (const th of headers) {
      expect(th).toHaveClass('md:sticky');
      expect(th.className).toContain(
        'md:top-[var(--staff-appbar-height,calc(var(--spacing-appbar)+env(safe-area-inset-top)))]',
      );
      // Not the fixed 56 px alone any more.
      expect(th.className).not.toMatch(/md:top-\[calc\(var\(--spacing-appbar\)/);
      // Unchanged: at the top where the bar scrolls away (a phone on its side), under the 64 px
      // desktop bar from lg.
      expect(th.className).toContain(
        'max-lg:[@media(max-height:500px)]:top-[env(safe-area-inset-top)]',
      );
      expect(th).toHaveClass('lg:top-16');
    }
  });
});
