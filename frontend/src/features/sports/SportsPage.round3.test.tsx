import { act, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * Sports & courts, review of #354 round 3: "Save" and "Undo" for a court count go away when they
 * work, which dropped keyboard focus to <body>; "Save" for fewer courts opened the confirm sheet
 * in the same moment, so closing the sheet put focus back on <body> too.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const card = async (name: string) =>
  (await screen.findByRole('heading', { name, level: 2 })).closest('li') as HTMLElement;

async function openCard(name: string) {
  const app = renderApp('/admin/sports', { persona: 'super_admin' });
  const li = await card(name);
  return { ...app, li, heading: within(li).getByRole('heading', { level: 2, name }) };
}

describe('the court count buttons that go away', () => {
  it('Save for more courts: focus moves to the sport name, not <body>', async () => {
    const { user, li, heading } = await openCard('Table tennis');
    await user.click(within(li).getByRole('button', { name: /^Increase/ }));
    await user.click(within(li).getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText(/Table tennis now has/)).toBeInTheDocument();
    await waitFor(() => expect(within(li).queryByRole('button', { name: /^Save/ })).toBeNull());
    expect(heading).toHaveFocus();
  });

  it('Undo: focus moves to the sport name', async () => {
    const { user, li, heading } = await openCard('Table tennis');
    await user.click(within(li).getByRole('button', { name: /^Increase/ }));
    await user.click(within(li).getByRole('button', { name: /^Undo/ }));
    expect(within(li).queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(heading).toHaveFocus();
  });

  it('Save for fewer courts, then Escape: focus comes back to the sport name', async () => {
    db.bookings.length = 0;
    const { user, li, heading } = await openCard('Badminton');
    await user.click(within(li).getByRole('button', { name: /^Decrease/ }));
    await user.click(within(li).getByRole('button', { name: /^Save/ }));
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(heading).toHaveFocus();
  });

  it('focus already moved elsewhere is left alone when a save lands', async () => {
    const { user, li } = await openCard('Table tennis');
    await user.click(within(li).getByRole('button', { name: /^Increase/ }));
    await user.click(within(li).getByRole('button', { name: /^Save/ }));
    const rename = within(li).getByRole('button', { name: /Rename/ });
    act(() => rename.focus());
    expect(await screen.findByText(/Table tennis now has/)).toBeInTheDocument();
    expect(rename).toHaveFocus();
  });
});
