import { CircleCheck, Clock, LandPlot, MapPin, Users } from 'lucide-react';
import { useCallback } from 'react';
import { Button, Card } from '@/components/ui';
import type { Booking, IsoDate } from '@/lib/api/types';
import { formatWhen } from './bookingUtils';
import { DetailList } from './DetailList';
import { InviteFriendsButton } from './InviteFriendsButton';

export interface BookingSuccessProps {
  booking: Booking;
  today: IsoDate | undefined;
  onDone: () => void;
}

/** S07 "You're in!" — booking details, Invite friends and Done. The Undo toast is shown by the page. */
export function BookingSuccess({ booking, today, onDone }: BookingSuccessProps) {
  // Move focus to the heading so screen readers announce the result (the sheet just closed).
  const focusHeading = useCallback((element: HTMLHeadingElement | null) => {
    element?.focus();
  }, []);

  return (
    <div className="mx-auto flex max-w-lg flex-col items-stretch pt-4 pb-28 lg:pt-8">
      <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-green-tint text-green">
        <CircleCheck aria-hidden="true" size={44} strokeWidth={1.75} />
      </span>
      <h1
        ref={focusHeading}
        tabIndex={-1}
        className="mt-5 mb-6 text-center font-display text-[2.25rem] leading-tight font-bold text-charcoal outline-none md:text-[2.75rem]"
      >
        You&apos;re in!
      </h1>

      <Card>
        <DetailList
          rows={[
            {
              icon: MapPin,
              label: 'Court',
              value: `${booking.sport_name} · ${booking.venue_name}`,
            },
            {
              icon: Clock,
              label: 'Time',
              value: formatWhen(booking.start_time, booking.end_time, today),
            },
            { icon: LandPlot, label: 'Booking', value: 'The whole court is yours' },
          ]}
        />
      </Card>

      <section
        aria-labelledby="invite-heading"
        className="mt-4 rounded-xl border border-gold/50 bg-gold-tint p-4 md:p-5"
      >
        <h2 id="invite-heading" className="flex items-center gap-2.5 text-lg font-bold text-ink">
          <Users aria-hidden="true" size={22} strokeWidth={2} className="text-gold-dark" />
          Playing with friends?
        </h2>
        <p className="mt-2 text-[0.9375rem] text-charcoal md:text-base">
          Send them a card with the court and time. They don&apos;t need to book anything.
        </p>
        <InviteFriendsButton variant="white" fullWidth className="mt-4" booking={booking} />
      </section>

      <Button variant="secondary" fullWidth className="mt-4" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
