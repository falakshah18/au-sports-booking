import { CalendarPlus, History } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '@/auth/useSession';
import {
  Banner,
  Button,
  ButtonLink,
  EmptyState,
  PageHeader,
  Segmented,
  Skeleton,
} from '@/components/ui';
import { getErrorMessage, useMyBookings } from '@/lib/api';
import type { Booking } from '@/lib/api/types';
import { addDays, toIstDateString } from '@/lib/time';
import { cancelInfo } from '@/features/booking/bookingUtils';
import { useServerNow } from '@/features/booking/hooks';
import { OfficeCancelledCard, PastBookingCard, UpcomingBookingCard } from './BookingCards';
import { CancelSpotSheet } from './CancelSpotSheet';

type Tab = 'upcoming' | 'past';

/**
 * S09 My bookings (Upcoming / Past) and S10 Cancel your spot. Counts only, never other players'
 * names. Cancel is hidden when self-cancellation is off or the cutoff (and the 3-minute grace)
 * has passed, with a line saying why.
 */
export default function MyBookingsPage() {
  const { me } = useSession();
  const settings = me?.settings;
  const query = useMyBookings();
  const data = query.data;
  // The API sends server_time (#53); the fetch time is only a stand-in until the first answer.
  const anchor =
    data?.server_time ??
    (query.dataUpdatedAt ? new Date(query.dataUpdatedAt).toISOString() : undefined);
  const serverNow = useServerNow(anchor, query.dataUpdatedAt);
  const today = anchor ? toIstDateString(anchor) : undefined;
  const [tab, setTab] = useState<Tab>('upcoming');
  const [cancelling, setCancelling] = useState<Booking | null>(null);

  const upcoming = data?.upcoming ?? [];
  const past = data?.past ?? [];
  // Recent office cancellations stay visible on Upcoming so the student notices them (S09).
  // TODO(contract): api-design.md doesn't say which list they belong to; we show
  // CANCELLED_BY_ADMIN bookings dated yesterday or later on Upcoming (they are also in Past).
  const officeNotices = today
    ? past.filter(
        (booking) =>
          booking.status === 'CANCELLED_BY_ADMIN' && booking.booking_date >= addDays(today, -1),
      )
    : [];

  let body;
  if (query.isPending) {
    body = (
      <div className="flex flex-col gap-4" aria-busy="true">
        <span className="sr-only" role="status">
          Loading your bookings
        </span>
        {[0, 1].map((index) => (
          <div key={index} className="rounded-xl border border-line bg-white p-5">
            <Skeleton className="mb-4 h-6 w-48" />
            <Skeleton lines={3} />
          </div>
        ))}
      </div>
    );
  } else if (query.isError) {
    body = (
      <Banner
        tone="danger"
        title="We couldn't load your bookings."
        text={getErrorMessage(query.error)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  } else if (tab === 'upcoming') {
    body =
      upcoming.length === 0 && officeNotices.length === 0 ? (
        <EmptyState
          icon={CalendarPlus}
          title="No upcoming bookings"
          text="Book a court and your spot will show up here."
          action={
            <ButtonLink to="/book" leadingIcon={CalendarPlus}>
              Book a court
            </ButtonLink>
          }
        />
      ) : (
        <ul aria-label="Upcoming bookings" className="flex flex-col gap-4">
          {upcoming.map((booking) => (
            <UpcomingBookingCard
              key={booking.id}
              booking={booking}
              today={today}
              serverNow={serverNow}
              info={
                settings && serverNow !== undefined
                  ? cancelInfo(booking, settings, serverNow)
                  : null
              }
              onCancel={setCancelling}
            />
          ))}
          {officeNotices.map((booking) => (
            <OfficeCancelledCard key={booking.id} booking={booking} today={today} />
          ))}
        </ul>
      );
  } else {
    body =
      past.length === 0 ? (
        <EmptyState
          icon={History}
          title="Nothing here yet"
          text="Games you've played or cancelled will show up here."
        />
      ) : (
        <ul aria-label="Past bookings" className="flex flex-col gap-3">
          {past.map((booking) => (
            <PastBookingCard key={booking.id} booking={booking} today={today} />
          ))}
        </ul>
      );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="My bookings" />
      <Segmented<Tab>
        label="Show bookings"
        fullWidth
        className="mb-5"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'upcoming', label: `Upcoming (${upcoming.length})` },
          { value: 'past', label: 'Past' },
        ]}
      />
      {body}
      <CancelSpotSheet booking={cancelling} onClose={() => setCancelling(null)} />
    </div>
  );
}
