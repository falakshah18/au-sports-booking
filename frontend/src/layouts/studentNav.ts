import { Building2, CalendarCheck, CalendarPlus, CircleUser } from 'lucide-react';
import type { BottomTab } from './components/BottomTabs';

/** Student navigation (brief §3): mobile bottom tabs. */
export const STUDENT_TABS: BottomTab[] = [
  { to: '/book', label: 'Book', icon: CalendarPlus },
  { to: '/my-bookings', label: 'My bookings', icon: CalendarCheck },
  { to: '/profile', label: 'Profile', icon: CircleUser },
];

/** Desktop top-bar links (wireframe SD01); Profile lives in the user menu on desktop. */
export const STUDENT_DESKTOP_LINKS: BottomTab[] = [
  { to: '/book', label: 'Book a court', icon: CalendarPlus },
  { to: '/my-bookings', label: 'My bookings', icon: CalendarCheck },
];

/**
 * The way back to the staff pages for a Super admin or Admin booking a court for themselves
 * (ADR-017). Shown only to staff; students never see a link to /admin.
 */
export const STAFF_RETURN_LINK: BottomTab = {
  to: '/admin',
  label: 'Sports office',
  icon: Building2,
};

/** Mobile tabs for staff on the booking pages: Profile (student only) becomes Sports office. */
export const STAFF_BOOKING_TABS: BottomTab[] = [
  STUDENT_TABS[0],
  STUDENT_TABS[1],
  STAFF_RETURN_LINK,
];

/** Desktop top-bar links for staff on the booking pages. */
export const STAFF_BOOKING_DESKTOP_LINKS: BottomTab[] = [
  ...STUDENT_DESKTOP_LINKS,
  STAFF_RETURN_LINK,
];
