import { ROLE_META } from '@/auth/roles';
import { Tag, type TagTone } from '@/components/ui';
import type { StaffRole } from '@/lib/api/types';

const TONES: Record<StaffRole, TagTone> = {
  super_admin: 'gold',
  admin: 'neutral',
};

/** Role tag as on AD05 / AD06 / AM10: Super admin (gold, like the top bar's tag), Admin (neutral). */
export function StaffRoleTag({ role, className }: { role: StaffRole; className?: string }) {
  const { label, icon } = ROLE_META[role];
  return (
    <Tag tone={TONES[role]} icon={icon} className={className}>
      {label}
    </Tag>
  );
}
