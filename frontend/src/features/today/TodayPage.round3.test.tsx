import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setClockSetting } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * Today, review of #354 round 3: a result of "Find a student by name" goes away when picked (the
 * list closes), which dropped keyboard focus to <body>; on a narrower desktop the roster sheet then
 * opened from <body> and closing it left focus there.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

async function pickFirstPlayer(width: number) {
  viewport(width);
  const app = renderApp('/admin/today', { persona: 'admin' });
  const cell = await screen.findByRole('button', {
    name: /^Badminton Court 1, 3 PM: .+, booked by /,
  });
  const name = /3 PM: (.+?), booked by/.exec(
    cell.getAttribute('aria-label') ?? cell.textContent,
  )![1];
  const search = screen.getByRole('searchbox', { name: 'Find a student by name' });
  await app.user.type(search, name.split(' ')[0]);
  const results = await screen.findByRole('list', { name: 'Players found today' });
  await app.user.click(within(results).getAllByRole('button')[0]);
  return { ...app, search };
}

describe('picking a student from "Find a student by name"', () => {
  it('narrower desktop: the roster sheet opens, and closing it puts focus back in the search box', async () => {
    const { user, search } = await pickFirstPlayer(1100);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(search).toHaveFocus();
  });

  it('wide desktop: focus stays in the search box, and closing the roster comes back to it', async () => {
    const { user, search } = await pickFirstPlayer(1440);
    const close = await screen.findByRole('button', { name: 'Close' });
    expect(search).toHaveFocus();
    await user.click(close);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull());
    expect(search).toHaveFocus();
  });
});

describe('"Hide earlier times" early in the day', () => {
  afterEach(() => setClockSetting('14:20'));

  it('is not offered when no earlier hour is folded away, so it can never vanish under focus', async () => {
    // 9:10 AM, courts open at 8: the board starts at 8 AM anyway, nothing to fold.
    setClockSetting('09:10');
    await pickFirstPlayer(1440);
    await screen.findByRole('button', { name: 'Close' });
    expect(screen.queryByRole('button', { name: 'Hide earlier times' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show earlier times' })).toBeNull();
  });
});
