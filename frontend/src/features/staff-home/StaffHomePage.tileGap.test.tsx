import { screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { makeSession, renderRoutes } from '@/test/utils';
import StaffHomePage from './StaffHomePage';

/*
 * QA 25 Dec 2026, round 2 (f-4): the "Right now" tiles stacked one under another (one column at
 * 200% text, two by two on a phone) sat flush, border on border: the list had only a column gap
 * (#354 changed `gap-3` to `gap-x-3`). Each tile is a subgrid over three of the list's rows, so a
 * row gap on the list also falls between a tile's own rows: the tile cancels it with its own gap
 * (0), and only the gaps between tiles stay. Measured in Chromium and WebKit by
 * e2e/layout-staff-bar.spec.ts (1, 2 and 4 columns).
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

describe('"Right now" tiles one under another', () => {
  it('have a row gap between them, as wide as the gap beside them', async () => {
    renderHome();
    const section = (await screen.findByRole('heading', { name: 'Right now' })).closest('section')!;
    const list = within(section).getByRole('list');
    expect(list).toHaveClass('gap-x-3', 'gap-y-3', 'md:gap-x-4', 'md:gap-y-4');
  });

  it("keep their own rows tight: each tile's subgrid sets its own gap to 0", async () => {
    renderHome();
    const section = (await screen.findByRole('heading', { name: 'Right now' })).closest('section')!;
    for (const tile of within(within(section).getByRole('list')).getAllByRole('listitem')) {
      expect(tile).toHaveClass('row-span-3', 'grid-rows-subgrid', 'gap-0');
    }
  });
});
