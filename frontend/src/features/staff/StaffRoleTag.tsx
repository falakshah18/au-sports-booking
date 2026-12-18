import { ROLE_META } from '@/auth/roles';
import { Tag, type TagTone } from '@/components/ui';
import type { StaffRole } from '@/lib/api/types';

const TONES: Record<StaffRole, TagTone> = {
  super_admin: 'solidRed',
  admin: 'red',
};

/** Role tag as on AD05 / AD06 / AM10: Super admin (solid red), Admin (red tint). */
export function StaffRoleTag({ role, className }: { role: StaffRole; className?: string }) {
  const { label, icon } = ROLE_META[role];
  return (
    <Tag tone={TONES[role]} icon={icon} className={className}>
      {label}
    </Tag>
  );
}
