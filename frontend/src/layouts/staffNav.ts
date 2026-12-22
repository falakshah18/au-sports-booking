import {
  Ban,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  Ellipsis,
  FileText,
  History,
  House,
  IdCard,
  LandPlot,
  ListChecks,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { can, type Permission, type PermissionSubject } from '@/auth/permissions';
import type { StaffRole } from '@/lib/api/types';

export type StaffNavId =
  | 'home'
  | 'today'
  | 'ids'
  | 'blocks'
  | 'history'
  | 'staff'
  | 'sports'
  | 'settings'
  | 'rules'
  | 'privacy'
  | 'audit'
  | 'book'
  | 'mybookings'
  | 'more';

export interface StaffNavItem {
  id: StaffNavId;
  /** Sidebar / page label (brief §3 plain-language names). */
  label: string;
  /** Shorter label for mobile bottom tabs. */
  tabLabel: string;
  to: string;
  icon: LucideIcon;
  /** null = every staff role. */
  permission: Permission | null;
  /** Match the path exactly (Home). */
  end?: boolean;
  /**
   * The staff member's own booking pages (ADR-017): shown only when `GET /me` `can_book` is true
   * (never to a personal-account Super admin).
   */
  bookingOnly?: boolean;
}

export const STAFF_NAV: Record<StaffNavId, StaffNavItem> = {
  home: {
    id: 'home',
    label: 'Home',
    tabLabel: 'Home',
    to: '/admin',
    icon: House,
    permission: 'view_dashboard',
    end: true,
  },
  today: {
    id: 'today',
    label: 'Today',
    tabLabel: 'Today',
    to: '/admin/today',
    icon: CalendarClock,
    permission: 'view_bookings',
  },
  ids: {
    id: 'ids',
    label: 'ID checks',
    tabLabel: 'IDs',
    to: '/admin/verifications',
    icon: IdCard,
    permission: 'review_ids',
  },
  blocks: {
    id: 'blocks',
    label: 'Block courts',
    tabLabel: 'Block',
    to: '/admin/blocks',
    icon: Ban,
    permission: 'block_courts',
  },
  history: {
    id: 'history',
    label: 'History & export',
    tabLabel: 'History',
    to: '/admin/history',
    icon: History,
    permission: 'view_history',
  },
  staff: {
    id: 'staff',
    label: 'Staff & roles',
    tabLabel: 'Staff',
    to: '/admin/staff',
    icon: Users,
    permission: 'manage_staff',
  },
  sports: {
    id: 'sports',
    label: 'Sports & courts',
    tabLabel: 'Sports',
    to: '/admin/sports',
    icon: LandPlot,
    permission: 'manage_setup',
  },
  settings: {
    id: 'settings',
    label: 'Booking rules',
    tabLabel: 'Rules',
    to: '/admin/settings',
    icon: SlidersHorizontal,
    permission: 'manage_setup',
  },
  rules: {
    id: 'rules',
    label: 'Rules & regulations',
    tabLabel: 'Regulations',
    to: '/admin/rules',
    icon: FileText,
    permission: 'manage_setup',
  },
  privacy: {
    id: 'privacy',
    label: 'Privacy notice',
    tabLabel: 'Privacy',
    to: '/admin/privacy',
    icon: ShieldCheck,
    permission: 'manage_setup',
  },
  audit: {
    id: 'audit',
    label: 'Activity log',
    tabLabel: 'Activity',
    to: '/admin/audit',
    icon: ListChecks,
    permission: 'view_audit_log',
  },
  book: {
    id: 'book',
    label: 'Book a court',
    tabLabel: 'Book',
    to: '/book',
    icon: CalendarPlus,
    permission: null,
    bookingOnly: true,
  },
  mybookings: {
    id: 'mybookings',
    label: 'My bookings',
    tabLabel: 'My bookings',
    to: '/my-bookings',
    icon: CalendarCheck,
    permission: null,
    bookingOnly: true,
  },
  more: {
    id: 'more',
    label: 'More',
    tabLabel: 'More',
    to: '/admin/more',
    icon: Ellipsis,
    permission: null,
  },
};

/** Sidebar top group. */
export const PRIMARY_NAV: readonly StaffNavId[] = ['home', 'today', 'ids', 'blocks'];
/** Sidebar "Manage" group (also the body of the mobile More page, plus Sign out). */
export const MORE_NAV: readonly StaffNavId[] = [
  'history',
  'staff',
  'sports',
  'settings',
  'rules',
  'privacy',
  'audit',
];

/**
 * Sidebar "Your bookings" group (also on the mobile More page): staff book courts for themselves on
 * the student booking pages (ADR-017, 19 Dec 2026).
 */
export const BOOKING_NAV: readonly StaffNavId[] = ['book', 'mybookings'];

/** Mobile bottom tabs per role (permissions.md §6); items the user can't use are dropped. */
export const MOBILE_TABS: Record<StaffRole, readonly StaffNavId[]> = {
  super_admin: ['home', 'today', 'ids', 'blocks', 'more'],
  admin: ['home', 'today', 'ids', 'blocks', 'more'],
};

/** Items of `ids` the user may use — the rest are hidden, never shown disabled. */
export function visibleNavItems(
  user: PermissionSubject,
  ids: readonly StaffNavId[],
): StaffNavItem[] {
  return ids
    .map((id) => STAFF_NAV[id])
    .filter((item) => !item.bookingOnly || canBookCourts(user))
    .filter((item) => item.permission === null || can(user, item.permission));
}

/** `GET /me` `can_book` for a staff member (a bare role never books). */
function canBookCourts(user: PermissionSubject): boolean {
  return typeof user === 'object' && user !== null && 'can_book' in user && user.can_book === true;
}
