import { CalendarCheck, CalendarPlus, CircleUser } from 'lucide-react';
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
