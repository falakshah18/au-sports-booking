import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { clearViewport, PHONE, setViewport } from '@/test/a11y';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import BlocksPage from './BlocksPage';

/*
 * F-10 (cross-browser QA, 25 Dec 2026): when `GET /sports` failed, the New block side stayed a
 * grey skeleton for good, and the error was a bare line at the top (with no Try again) beside the
 * list's own notice. Now the courts' failure is one notice, with Try again, where the form goes.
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
  setPersonaId('super_admin');
});

const OUR_SIDE = 'Something went wrong on our side. Please try again.';

function renderPage() {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  // In a router: the "no courts" notice links a Super admin to Sports & courts.
  return renderRoutes([{ path: '/admin/blocks', element: <BlocksPage /> }], {
    initialPath: '/admin/blocks',
    session: makeSession(me),
  });
}

/** `GET /sports` fails until `state.down` is set to false. */
function sportsDown() {
  const state = { down: true, calls: 0 };
  server.use(
    http.get(api('/sports'), () => {
      state.calls += 1;
      return state.down
        ? HttpResponse.json({ error_code: 'SERVER_ERROR', message: 'x' }, { status: 500 })
        : undefined;
    }),
  );
  return state;
}

const skeletons = () => document.querySelectorAll('.animate-pulse');

describe('F-10 Block courts when the courts cannot be loaded (desktop)', () => {
  it('shows one notice with Try again in the New block panel, not a skeleton for good', async () => {
    const user = userEvent.setup();
    const state = sportsDown();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    const notice = await within(panel).findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent("We couldn't load the courts");
    expect(notice).toHaveTextContent(OUR_SIDE);
    // The list loads (its cards are there), and nothing else says the same thing.
    await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ });
    expect(screen.getAllByText(OUR_SIDE)).toHaveLength(1);
    expect(skeletons()).toHaveLength(0);

    state.down = false;
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(
      await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(panel).queryByRole('alert')).toBeNull();
    // Focus was on Try again, which has gone: it moves to the panel's heading, not <body>.
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'New block' })).toHaveFocus(),
    );
  });

  it('the blocks and the courts both failing: one notice each, each with Try again', async () => {
    sportsDown();
    server.use(
      http.get(api('/admin/blocks'), () =>
        HttpResponse.json({ error_code: 'SERVER_ERROR', message: 'x' }, { status: 500 }),
      ),
    );
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await within(panel).findByText("We couldn't load the courts", {}, { timeout: 3000 });
    await screen.findByText("We couldn't load the blocks", {}, { timeout: 3000 });
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    }
    expect(skeletons()).toHaveLength(0);
  });

  it('closing the panel leaves no courts notice on the page; New block shows it again', async () => {
    const user = userEvent.setup();
    sportsDown();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await within(panel).findByText("We couldn't load the courts", {}, { timeout: 3000 });
    await user.click(within(panel).getByRole('button', { name: 'Close new block' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New block' })).toBeNull());
    expect(screen.queryByText(OUR_SIDE)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'New block' }));
    const again = await screen.findByRole('region', { name: 'New block' });
    expect(within(again).getByText("We couldn't load the courts")).toBeInTheDocument();
  });

  it('no sport open for booking: says so instead of a skeleton for good', async () => {
    server.use(http.get(api('/sports'), () => HttpResponse.json([])));
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    expect(
      await within(panel).findByText(/There are no courts to block/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(skeletons()).toHaveLength(0);
  });
});

describe('F-10 Block courts when the courts cannot be loaded (phone)', () => {
  beforeEach(() => setViewport(PHONE));

  it('one notice with Try again under New block; once loaded, New block opens the wizard', async () => {
    const user = userEvent.setup();
    const state = sportsDown();
    renderPage();
    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent("We couldn't load the courts");
    expect(screen.getAllByText(OUR_SIDE)).toHaveLength(1);
    state.down = false;
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: /new block/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New block' });
    expect(
      await within(dialog).findByRole('button', { name: 'Lawn tennis Court 1' }),
    ).toBeInTheDocument();
  });
});
