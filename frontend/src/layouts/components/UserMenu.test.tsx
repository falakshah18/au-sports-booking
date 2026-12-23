import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import { UserMenu } from './UserMenu';

function renderMenu() {
  return renderRoutes([{ path: '/', element: <UserMenu profileTo="/profile" /> }], {
    session: makeSession(makeMe({ full_name: 'Meher Shah' })),
  });
}

describe('UserMenu', () => {
  it('is a menu button whose items support Arrow, Home and End keys', async () => {
    const user = userEvent.setup();
    renderMenu();
    const button = screen.getByRole('button', { name: /Account menu/ });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');

    await user.click(button);
    const menu = screen.getByRole('menu', { name: /Account menu/ });
    const profile = within(menu).getByRole('menuitem', { name: 'Profile' });
    const signOut = within(menu).getByRole('menuitem', { name: 'Sign out' });

    await user.keyboard('{ArrowDown}');
    expect(profile).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(signOut).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(profile).toHaveFocus();
    await user.keyboard('{End}');
    expect(signOut).toHaveFocus();
    await user.keyboard('{Home}');
    expect(profile).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(signOut).toHaveFocus();
  });

  it('ArrowUp on the closed button opens the menu on its last item', async () => {
    const user = userEvent.setup();
    renderMenu();
    const button = screen.getByRole('button', { name: /Account menu/ });
    button.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
  });

  it('lets a long name truncate at 200% text without pushing the header wider', () => {
    const name = 'A'.repeat(60);
    renderRoutes([{ path: '/', element: <UserMenu profileTo="/profile" /> }], {
      session: makeSession(makeMe({ full_name: name })),
    });
    const button = screen.getByRole('button', { name: /Account menu/ });
    expect(button).toHaveClass('min-w-0');
    const nameSpan = screen.getByText(name);
    expect(nameSpan).toHaveClass('min-w-0', 'truncate');
  });

  it('Esc closes the menu and returns focus to its button', async () => {
    const user = userEvent.setup();
    renderMenu();
    const button = screen.getByRole('button', { name: /Account menu/ });
    await user.click(button);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });
});
