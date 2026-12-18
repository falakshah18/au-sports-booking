import type { StaffRole } from '@/lib/api/types';

/** Top to bottom on the role picker (AD06). */
export const ROLE_ORDER: readonly StaffRole[] = ['super_admin', 'admin'];

export interface RoleCopy {
  bestFor: string;
  can: string;
  cant?: string;
}

/** "Best for / Can / Can't" per role (AD06). The only difference is the Booking rules page. */
export function roleCopy(role: StaffRole): RoleCopy {
  switch (role) {
    case 'super_admin':
      return {
        bestFor: 'the sports office manager',
        can: 'Everything, including the booking rules, the terms students accept and the sports and courts.',
      };
    case 'admin':
      return {
        bestFor: 'front-desk and sports staff',
        can: 'Everything else: approve IDs, cancel bookings, block courts, add Admins, see history and the activity log.',
        cant: "Can't change the booking rules (hours, slot length, limits, terms), the sports and courts, or other Super admins.",
      };
  }
}

/** What a new Super admin will be able to change (asked once more before granting). */
export const SUPER_ADMIN_POWERS =
  'the booking rules (hours, slot length, limits and the terms students accept), the sports and courts, and every staff member, including other Super admins';

export type Access = 'can' | 'no';

/** "What each role can do" (permissions.md matrix), in words. */
export function roleMatrix(): Array<{ capability: string; access: Record<StaffRole, Access> }> {
  return [
    {
      capability: 'See Home, Today and who booked each court',
      access: { super_admin: 'can', admin: 'can' },
    },
    {
      capability: 'Approve or reject student IDs',
      access: { super_admin: 'can', admin: 'can' },
    },
    {
      capability: 'Cancel bookings and block courts',
      access: { super_admin: 'can', admin: 'can' },
    },
    {
      capability: 'Add or remove Admins',
      access: { super_admin: 'can', admin: 'can' },
    },
    {
      capability: 'See history, download it and see the activity log',
      access: { super_admin: 'can', admin: 'can' },
    },
    {
      capability: 'Change booking rules and the terms students accept',
      access: { super_admin: 'can', admin: 'no' },
    },
    {
      capability: 'Add sports and change how many courts each has',
      access: { super_admin: 'can', admin: 'no' },
    },
    {
      capability: 'Add, change or remove Super admins',
      access: { super_admin: 'can', admin: 'no' },
    },
  ];
}
