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

/*
 * QA 26 Dec 2026, round 3: keyboard focus moved back up the list was scrolled to the page's scroll
 * padding, 1rem under the bar, where the opaque column names (2.5rem + 2px) covered it. The page's
 * scroll padding adds their height while they are on the page (index.css, `data-sticky-head`); the
 * value there is this row's height, so the row must stay one line of text-sm with py-2.5 and a
 * 1 px border above and below.
 */
describe("History's sticky column names and the page's scroll padding", () => {
  it('mark their row for the scroll padding, and keep the height it counts on', async () => {
    renderApp('/admin/history', { persona: 'admin' });
    const table = await screen.findByRole('table', {
      name: /^Bookings (today|this week|this month|in )/,
    });
    const head = table.querySelector('thead')!;
    expect(head).toHaveAttribute('data-sticky-head');
    expect(head.querySelector('tr')).toHaveClass('text-sm');
    for (const th of within(table).getAllByRole('columnheader')) {
      expect(th).toHaveClass('py-2.5', 'border-y', 'whitespace-nowrap');
    }
  });
});
