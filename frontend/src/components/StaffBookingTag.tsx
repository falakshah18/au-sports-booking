import { UserCheck } from 'lucide-react';
import { Tag } from '@/components/ui';
import { STAFF_BOOKING_LABEL } from '@/lib/staffBooking';

/**
 * "Staff" on a booking a Super admin or Admin made for themselves (ADR-017, open item 35), on
 * every staff list of bookings (Today, History, cancel and clash lists). A word, not colour alone.
 * Students never see it: their pages never name who booked.
 */
export function StaffBookingTag({ className }: { className?: string }) {
  return (
    <Tag tone="gold" size="sm" icon={UserCheck} className={className}>
      {STAFF_BOOKING_LABEL}
    </Tag>
  );
}
