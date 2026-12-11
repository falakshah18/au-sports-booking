import { ROLE_META } from '@/auth/roles';
import type { StaffRole } from '@/lib/api/types';
import { cn } from '@/lib/cn';

export interface RoleTagProps {
  role: StaffRole;
  /** 'onDark' for the red header (light gold pill). */
  variant?: 'default' | 'onDark';
  className?: string;
}

/** Gold role tag: Super admin (shield-check) / Reception admin (user-check) / View only (eye). */
export function RoleTag({ role, variant = 'default', className }: RoleTagProps) {
  const { label, icon: Icon } = ROLE_META[role];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap',
        variant === 'onDark'
          ? 'border-gold-tint bg-gold-tint text-gold-dark'
          : 'border-gold/50 bg-gold-tint text-gold-dark',
        className,
      )}
    >
      <Icon aria-hidden="true" size={15} strokeWidth={2} />
      {label}
    </span>
  );
}
