import { Eye, ShieldCheck, UserCheck, type LucideIcon } from 'lucide-react';
import type { StaffRole } from '@/lib/api/types';

export interface RoleMeta {
  role: StaffRole;
  label: string;
  icon: LucideIcon;
}

/** Display name + Lucide icon per staff role (brief §5 icon mapping). */
export const ROLE_META: Record<StaffRole, RoleMeta> = {
  super_admin: { role: 'super_admin', label: 'Super admin', icon: ShieldCheck },
  reception_admin: { role: 'reception_admin', label: 'Reception admin', icon: UserCheck },
  view_only: { role: 'view_only', label: 'View only', icon: Eye },
};

/** The one plain sentence View only users always see (permissions.md §6). */
export const VIEW_ONLY_SENTENCE =
  "You can view bookings and reports but can't make changes. Ask a Super admin if something needs fixing.";

/** Short form for the mobile banner above the tabs. */
export const VIEW_ONLY_SHORT =
  "View only — you can view bookings and reports but can't make changes.";
