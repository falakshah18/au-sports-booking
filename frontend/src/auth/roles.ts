import { ShieldCheck, UserCheck, type LucideIcon } from 'lucide-react';
import type { StaffRole } from '@/lib/api/types';

export interface RoleMeta {
  role: StaffRole;
  label: string;
  icon: LucideIcon;
}

/** Display name + Lucide icon per staff role (brief §5 icon mapping). */
export const ROLE_META: Record<StaffRole, RoleMeta> = {
  super_admin: { role: 'super_admin', label: 'Super admin', icon: ShieldCheck },
  admin: { role: 'admin', label: 'Admin', icon: UserCheck },
};
