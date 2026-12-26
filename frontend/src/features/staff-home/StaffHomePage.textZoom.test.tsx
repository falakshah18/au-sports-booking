import { screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { makeSession, renderRoutes } from '@/test/utils';
import StaffHomePage from './StaffHomePage';

/*
 * QA 25 Dec 2026: at 200% text the Sports office home was 415 px wide on 393 and 320 px phones
 * (WCAG 1.4.4, 1.4.10): two tiles a row left each 79 px for "Bookings today", the next hour's
 * rows kept the time, the court and "Booked" on one line, and at 320 px "afternoon," was wider
 * than the column. Checked in WebKit and Chromium by e2e/layout-text-zoom.spec.ts (/admin at 393
 * and 320 px, normal text unchanged); this keeps the classes that do it.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

function renderHome() {
  setPersonaId('admin');
  const userId = PERSONAS.find((p) => p.id === 'admin')!.userId!;
  renderRoutes([{ path: '/admin', element: <StaffHomePage /> }], {
    initialPath: '/admin',
    session: makeSession(toMe(findUser(userId)!)),
  });
}

describe('Staff Home at large text sizes', () => {
  it('lays the tiles out by the room they have in rem (a size container), not the screen', async () => {
    renderHome();
    const section = (await screen.findByRole('heading', { name: 'Right now' })).closest('section')!;
    expect(section).toHaveClass('@container');
    const list = within(section).getByRole('list');
    expect(list).toHaveClass(
      'grid-cols-1',
      '@min-[17rem]:grid-cols-2',
      '@min-[37.5rem]:grid-cols-4',
    );
    // A media query does not see the page's text size: no screen-width column count is left.
    expect(list.className).not.toMatch(/(^|\s)(sm|md|lg):grid-cols-/);
    const tiles = within(list).getAllByRole('listitem');
    expect(tiles).toHaveLength(4);
    for (const tile of tiles) expect(tile).toHaveClass('min-w-0', 'break-words');
  });

  it('wraps the next hour rows: the court goes under the time when the row is too narrow', async () => {
    renderHome();
    const card = (await screen.findByRole('heading', { name: 'Next hour' })).closest('section')!;
    expect(card.firstElementChild).toHaveClass('flex-wrap');
    const rows = within(card).getAllByRole('listitem');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toHaveClass('flex', 'flex-wrap');
      expect(within(row).getByText('Booked')).toHaveClass('shrink-0');
      const court = row.querySelector('time')!.nextElementSibling!;
      expect(court).toHaveClass('min-w-0', 'grow', 'basis-20', 'break-words');
    }
  });

  it('lets the greeting break a word that is wider than the screen', async () => {
    renderHome();
    const heading = await screen.findByRole('heading', { level: 1, name: /, Ravi$/ });
    expect(heading.closest('header')).toHaveClass('break-words');
  });
});
