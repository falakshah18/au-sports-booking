import { CalendarCheck, CalendarPlus, History, type LucideIcon } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useSession } from '@/auth/useSession';
import { Banner, Button, ButtonLink, Segmented, Skeleton } from '@/components/ui';
import { couldntRefresh, getErrorMessage, useMyBookings } from '@/lib/api';
import { addDays, toIstDateString } from '@/lib/time';
import { cancelInfo } from '@/features/booking/bookingUtils';
import { useServerNow } from '@/features/booking/hooks';
import { useTryAgain } from '@/features/booking/useTryAgain';
import { CancelledBookingRow, DayGroup, PastBookingRow, UpcomingBookingRow } from './BookingCards';
import { groupByDay, newestBookingFirst } from './bookingDays';

type Tab = 'upcoming' | 'past';

/**
 * Empty list in AU Native: the same look as EmptyState's native variant (a line icon beside a
 * Playfair line, then what to do), without its top rule: the tabs already draw one.
 */
function EmptyList({
  icon: Icon,
  title,
  text,
  action,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="pt-6 pb-8">
      <div className="flex items-center gap-2.5">
        <Icon aria-hidden="true" size={22} strokeWidth={1.6} className="shrink-0 text-slate" />
        <p className="font-display text-[1.375rem] leading-[1.15] font-normal text-ink">{title}</p>
      </div>
      <p className="mt-1.5 text-[0.9375rem] leading-[1.45] text-charcoal">{text}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/**
 * S09 My bookings (Upcoming / Past) and S10 Cancel a booking, in AU Native (handoff SPEC §4.8):
 * text tabs, bookings grouped by day under an eyebrow, one ruled row per booking, and Cancel
 * opening an inline panel in the row. Never other players' names. Cancel is hidden when
 * self-cancellation is off or the cutoff (and the 3-minute grace) has passed, with a line saying
 * why.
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
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // Try again goes once it works: focus moves to the title, not <body>; one that fails says
  // "still" (review of #354).
  const retry = useTryAgain(query, titleRef);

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
  // The booking made last comes first, so a staff member (and a student) sees the one just made
  // without scrolling; the office's recent cancellations follow the games still to play, newest
  // game first, so a notice never pushes a playable booking down.
  const upcomingRows = [
    ...[...upcoming].sort(newestBookingFirst),
    ...[...officeNotices].sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time)),
  ];

  function cancelled() {
    setCancellingId(null);
    // The row goes away: put focus somewhere stable instead of on the page body.
    titleRef.current?.focus();
  }

  let body;
  if (query.isPending && !retry.trying) {
    body = (
      <div aria-busy="true" className="pt-4">
        <span className="sr-only" role="status">
          Loading your bookings
        </span>
        <Skeleton className="h-3 w-48 rounded-au" />
        {[0, 1].map((index) => (
          <div
            key={index}
            className="grid grid-cols-[44px_1fr] gap-3 border-b border-line py-3"
            aria-hidden="true"
          >
            <Skeleton className="size-11 rounded-au" />
            <div>
              <Skeleton className="mb-2 h-5 w-40 rounded-au" />
              <Skeleton className="mb-1.5 w-48 rounded-au" />
              <Skeleton className="w-32 rounded-au" />
            </div>
          </div>
        ))}
      </div>
    );
  } else if (!data && (query.isError || retry.trying)) {
    // Only when there are none to show: a failed refresh (offline, on focus) keeps the list. The
    // error stays while Try again runs (TanStack goes back to pending with no data).
    body = (
      <Banner
        tone="danger"
        className="mt-4"
        title={
          retry.failedAgain
            ? "We still couldn't load your bookings."
            : "We couldn't load your bookings."
        }
        text={getErrorMessage(retry.error)}
        action={
          <Button size="sm" variant="secondary" loading={retry.trying} onClick={retry.tryAgain}>
            Try again
          </Button>
        }
      />
    );
  } else if (tab === 'upcoming') {
    body =
      upcomingRows.length === 0 ? (
        <EmptyList
          icon={CalendarCheck}
          title="No upcoming bookings"
          text="Book a court and it will show up here."
          action={
            <ButtonLink to="/book" leadingIcon={CalendarPlus}>
              Book a court
            </ButtonLink>
          }
        />
      ) : (
        <ul aria-label="Upcoming bookings" className="pt-4">
          {groupByDay(upcomingRows).map(([date, bookings]) => (
            <DayGroup key={date} date={date} today={today}>
              {bookings.map((booking) =>
                booking.status === 'CONFIRMED' ? (
                  <UpcomingBookingRow
                    key={booking.id}
                    booking={booking}
                    serverNow={serverNow}
                    info={
                      settings && serverNow !== undefined
                        ? cancelInfo(booking, settings, serverNow)
                        : null
                    }
                    cancelOpen={cancellingId === booking.id}
                    onCancelOpen={(open) => setCancellingId(open ? booking.id : null)}
                    onCancelled={cancelled}
                  />
                ) : (
                  <CancelledBookingRow key={booking.id} booking={booking} bookAgain today={today} />
                ),
              )}
            </DayGroup>
          ))}
        </ul>
      );
  } else {
    body =
      past.length === 0 ? (
        <EmptyList
          icon={History}
          title="Nothing here yet"
          text="Games you've played or cancelled will show up here."
        />
      ) : (
        <ul aria-label="Past bookings" className="pt-4">
          {groupByDay(past).map(([date, bookings]) => (
            <DayGroup key={date} date={date} today={today}>
              {bookings.map((booking) => (
                <PastBookingRow key={booking.id} booking={booking} today={today} />
              ))}
            </DayGroup>
          ))}
        </ul>
      );
  }

  return (
    // The same column as Profile (raters, 22 Dec 2026: the title jumped between the tabs).
    <div className="mx-auto max-w-2xl lg:mx-0">
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="font-display text-[2rem] leading-[1.1] font-normal tracking-[-0.01em] text-ink focus:outline-none lg:text-[2.5rem]"
      >
        My bookings
      </h1>
      <Segmented<Tab>
        label="Show bookings"
        description="Upcoming and Past are one choice in a radio group: use the arrow keys to switch."
        variant="chips"
        fullWidth
        className="mt-4"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'upcoming', label: 'Upcoming', count: upcoming.length },
          { value: 'past', label: 'Past' },
        ]}
      />
      {/* On the page before there is anything to say: a live region that mounts with its text
          is often not read out (review of #354). */}
      <div role="status" data-refresh-status="">
        {couldntRefresh(query) && data && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] text-amber">
            <span>
              {retry.failedAgain ? "Still couldn't" : "Couldn't"} refresh your bookings. This list
              may be out of date.
            </span>
            <Button size="sm" variant="secondary" loading={retry.trying} onClick={retry.tryAgain}>
              Try again
            </Button>
          </div>
        )}
      </div>
      {body}
    </div>
  );
}
