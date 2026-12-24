import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Block courts, review of #354 round 5 (staff-r4-6, already on main): Escape that closed the
 * desktop user menu also closed the New block or Edit panel, and what was typed was lost. The
 * panel took every Escape on the page that no modal sheet took.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

describe('Escape for the user menu over the desktop panel', () => {
  it('closes the menu only: the New block panel keeps its reason', async () => {
    const { user } = renderApp('/admin/blocks', { persona: 'super_admin' });
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching camp',
    );
    const menuButton = screen.getByRole('button', { name: /Account menu/ });
    await user.click(menuButton);
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(menuButton).toHaveFocus();
    expect(
      within(screen.getByRole('region', { name: 'New block' })).getByRole('textbox', {
        name: 'Reason students will see',
      }),
    ).toHaveValue('Coaching camp');
  });

  it('closes the menu only: the Edit panel keeps its change', async () => {
    const { user } = renderApp('/admin/blocks', { persona: 'super_admin' });
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college final' },
    });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(
      within(screen.getByRole('region', { name: 'Edit block' })).getByLabelText(
        'Reason students will see',
      ),
    ).toHaveValue('Inter-college final');
  });

  it('Escape with focus in the panel still closes it', async () => {
    const { user } = renderApp('/admin/blocks', { persona: 'super_admin' });
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    await user.click(within(panel).getByLabelText('Reason students will see'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit block' })).toBeNull());
  });
});
