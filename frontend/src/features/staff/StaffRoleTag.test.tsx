import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StaffRole } from '@/lib/api/types';
import { RoleMatrix } from './RoleMatrix';
import { StaffRoleTag } from './StaffRoleTag';

// A variable, not a literal: `role="admin"` reads to jsx-a11y as an (invalid) ARIA role.
const roleTag = (role: StaffRole, className?: string) => (
  <StaffRoleTag role={role} className={className} />
);

describe('StaffRoleTag (AU Native, 21 Dec)', () => {
  it('Super admin is gold, with the ShieldUser icon', () => {
    const { container } = render(roleTag('super_admin'));
    const tag = screen.getByText('Super admin');
    expect(tag).toHaveClass('bg-gold-tint', 'text-gold-dark', 'rounded-au');
    expect(container.querySelector('svg')).toHaveClass('lucide-shield-user');
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('Admin is neutral, with the UserCog icon', () => {
    const { container } = render(roleTag('admin'));
    const tag = screen.getByText('Admin');
    expect(tag).toHaveClass('bg-offwhite', 'text-charcoal');
    expect(tag).not.toHaveClass('bg-gold-tint');
    expect(container.querySelector('svg')).toHaveClass('lucide-user-cog');
  });

  it('is words, never colour alone: the role name is the whole text', () => {
    const { container } = render(roleTag('admin', 'ml-2'));
    expect(container.textContent).toBe('Admin');
    expect(container.firstElementChild).toHaveClass('ml-2');
  });
});

describe('RoleMatrix', () => {
  it('is a section headed "What each role can do", Super admin column first', () => {
    render(<RoleMatrix />);
    const section = screen.getByRole('region', { name: 'What each role can do' });
    expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent(
      'What each role can do',
    );
    const headers = within(section)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toEqual(['Task', 'Super admin', 'Admin']);
  });

  it('scrolls sideways from the keyboard on small screens', () => {
    render(<RoleMatrix />);
    const scroller = screen.getByRole('region', { name: /scrolls sideways/ });
    expect(scroller).toHaveAttribute('tabindex', '0');
  });

  it('answers each task with words (Can do / No), never an icon alone', () => {
    render(<RoleMatrix />);
    for (const cell of screen.getAllByRole('cell')) {
      expect(['Can do', 'No']).toContain(cell.textContent);
    }
  });
});
