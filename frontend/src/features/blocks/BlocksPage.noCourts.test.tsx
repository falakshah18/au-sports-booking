import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { clearViewport, PHONE, setViewport } from '@/test/a11y';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import type { Me, StaffRole } from '@/lib/api/types';
import BlocksPage from './BlocksPage';

/*
 * Round 2 of the 25 Dec 2026 QA (staff): with no court open for booking, Block courts told every
 * staff member "Courts are added in Sports & courts". Block courts is open to Admins, but Sports &
 * courts is Super admin only (manage_setup): an Admin was sent to a page they cannot open, with no
 * other way forward. The notice now suits the role.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const NO_COURT_OPEN = 'No sport has a court open for booking.';
const ASK_SUPER_ADMIN = 'Ask a Super admin to open one in Sports & courts.';

function renderAs(role: StaffRole) {
  setPersonaId(role);
  // Every sport closed: `GET /sports` lists none with a court open for booking.
  server.use(http.get(api('/sports'), () => HttpResponse.json([])));
  const me = makeMe({ id: `u-${role}`, role, full_name: 'Staff Member' });
  return renderBlocks(me);
}

function renderBlocks(me: Me) {
  return renderRoutes([{ path: '/admin/blocks', element: <BlocksPage /> }], {
    initialPath: '/admin/blocks',
    session: makeSession(me),
  });
}

async function notice() {
  const title = await screen.findByText('There are no courts to block', {}, { timeout: 3000 });
  return title.closest<HTMLElement>('[role="status"], [role="alert"], div')!.parentElement!;
}

describe.each([
  { layout: 'desktop', phone: false },
  { layout: 'phone', phone: true },
])('Block courts with no court open ($layout)', ({ phone }) => {
  beforeEach(() => {
    if (phone) setViewport(PHONE);
  });

  it('a Super admin (manage_setup) is pointed to Sports & courts, as a link', async () => {
    renderAs('super_admin');
    const box = await notice();
    expect(box).toHaveTextContent(NO_COURT_OPEN);
    expect(box).toHaveTextContent('Courts are added in Sports & courts.');
    expect(box).not.toHaveTextContent(ASK_SUPER_ADMIN);
    expect(within(box).getByRole('link', { name: 'Sports & courts' })).toHaveAttribute(
      'href',
      '/admin/sports',
    );
  });

  it('an Admin (no manage_setup) is told to ask a Super admin, with no link they cannot use', async () => {
    renderAs('admin');
    const box = await notice();
    expect(box).toHaveTextContent(`${NO_COURT_OPEN} ${ASK_SUPER_ADMIN}`);
    expect(box).not.toHaveTextContent('Courts are added in');
    expect(within(box).queryByRole('link')).toBeNull();
  });
});

it('follows the server-sent permissions, not only the role name', async () => {
  // An Admin whose GET /me somehow lists manage_setup is treated as able to open Sports & courts:
  // the page and the router read the same `can()`.
  setPersonaId('admin');
  server.use(http.get(api('/sports'), () => HttpResponse.json([])));
  const me = makeMe({ id: 'u-admin', role: 'admin', full_name: 'Staff Member' });
  renderBlocks({ ...me, permissions: [...(me.permissions ?? []), 'manage_setup'] });
  const box = await notice();
  expect(within(box).getByRole('link', { name: 'Sports & courts' })).toBeInTheDocument();
});
