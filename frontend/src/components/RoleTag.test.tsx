import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ROLE_META } from '@/auth/roles';
import type { StaffRole } from '@/lib/api/types';
import { RoleTag, type RoleTagProps } from './RoleTag';

// A variable, not a literal: `role="admin"` reads to jsx-a11y as an (invalid) ARIA role.
const roleTag = (role: StaffRole, props: Omit<RoleTagProps, 'role'> = {}) => (
  <RoleTag role={role} {...props} />
);

describe('RoleTag', () => {
  it('Super admin: the ShieldUser icon and the words', () => {
    const { container } = render(roleTag('super_admin'));
    expect(screen.getByText('Super admin')).toBeInTheDocument();
    const svg = container.querySelector('svg');
    expect(svg).toHaveClass('lucide-shield-user');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('Admin: the UserCog icon and the words', () => {
    const { container } = render(roleTag('admin'));
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(container.querySelector('svg')).toHaveClass('lucide-user-cog');
  });

  it('the role table names the icons (no shield/crown leftovers)', () => {
    expect(ROLE_META.super_admin.icon.displayName).toBe('ShieldUser');
    expect(ROLE_META.admin.icon.displayName).toBe('UserCog');
    expect(ROLE_META.super_admin.label).toBe('Super admin');
    expect(ROLE_META.admin.label).toBe('Admin');
  });

  it('is gold with 6px corners on light grounds and on the red bar', () => {
    const { container, rerender } = render(roleTag('admin'));
    const tag = container.firstElementChild!;
    expect(tag).toHaveClass('rounded-au', 'bg-gold-tint', 'text-gold-dark', 'border-gold/50');
    expect(tag.className).not.toMatch(/rounded-full|uppercase|tracking-/);
    rerender(roleTag('admin', { variant: 'onDark' }));
    expect(container.firstElementChild).toHaveClass('bg-gold-tint', 'border-gold-tint');
  });

  it('its whole text is the role name: no "AU" or extra words', () => {
    const { container } = render(roleTag('super_admin', { className: 'shrink-0' }));
    expect(container.textContent).toBe('Super admin');
    expect(container.firstElementChild).toHaveClass('shrink-0');
  });
});
