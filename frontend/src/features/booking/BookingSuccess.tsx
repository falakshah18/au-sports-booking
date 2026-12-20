import { CalendarPlus, Check } from 'lucide-react';
import { useCallback } from 'react';
import { sportMeta } from '@/components/brand/sportMeta';
import type { Booking, IsoDate } from '@/lib/api/types';
import { successDay, successLine } from './bookingCopy';
import { formatSlotRange, whenPhrase } from './bookingUtils';
import { downloadBookingIcs } from './calendarFile';
import { DetailRows, type DetailRowsItem } from './DetailList';
import { InviteFriendsButton } from './InviteFriendsButton';

export interface BookingSuccessProps {
  booking: Booking;
  today: IsoDate | undefined;
  onDone: () => void;
  /** Bookings left on the booking's day after this one; unknown (null/undefined) says less. */
  remainingToday?: number | null;
  /** The daily limit, for "That was your second booking today." Without it: "your last booking". */
  dailyLimit?: number | null;
}

/* Secondary look at 15.5px for the 2-up row (SPEC §3: "15.5 in a 2-up row"). */
const twoUpButton =
  'inline-flex min-h-13 items-center justify-center gap-2 rounded-au border border-ink bg-white px-3 ' +
  'text-[0.96875rem] leading-tight font-semibold text-ink transition-colors hover:bg-offwhite active:bg-offwhite';

/**
 * S07 "You're in!" in AU Native (SPEC §4.7): AU's photo of the venue, "Booked", the details,
 * then Invite friends, Add to calendar and Done. The 3-minute Undo toast is shown by the page.
 */
export function BookingSuccess({
  booking,
  today,
  onDone,
  remainingToday,
  dailyLimit,
}: BookingSuccessProps) {
  // Move focus to the heading so screen readers announce the result (the sheet just closed).
  const focusHeading = useCallback((element: HTMLHeadingElement | null) => {
    element?.focus();
  }, []);

  const meta = sportMeta(booking.sport_name);
  const rows: DetailRowsItem[] = [
    { label: 'Court', value: `${booking.sport_name}, ${booking.venue_name}` },
    { label: 'Day', value: successDay(booking.booking_date, today) },
    { label: 'Time', value: formatSlotRange(booking.start_time, booking.end_time) },
  ];
  if (meta.where) rows.push({ label: 'Where', value: meta.where });

  return (
    <div className="mx-auto flex max-w-lg flex-col items-stretch pb-28 lg:pb-12">
      {meta.photo && (
        // Phones: full bleed and up under the status bar (main has 20px sides and a top padding).
        // Wider screens: a contained picture with 2px corners.
        <figure className="max-md:-mx-5 max-md:-mt-[max(1.5rem,env(safe-area-inset-top))]">
          <div className="relative h-[262px] overflow-hidden md:rounded-au">
            <img
              src={meta.photo}
              alt=""
              decoding="async"
              className="block size-full object-cover"
            />
            {/* Only overlay allowed on a photo: a dark top gradient for the status bar (SPEC §2). */}
            <div
              aria-hidden="true"
              className="absolute inset-x-0 top-0 h-20 bg-linear-to-b from-[rgba(20,22,26,0.45)] to-[rgba(20,22,26,0)]"
            />
          </div>
          <figcaption className="flex justify-between gap-3 pt-2 text-[0.78125rem] leading-[1.4] text-slate max-md:px-5">
            <span>{meta.caption}</span>
            <span className="shrink-0">Photo: AU</span>
          </figcaption>
        </figure>
      )}

      <p
        className={`${meta.photo ? 'mt-[22px]' : 'lg:pt-4'} flex items-center gap-1.5 text-sm font-semibold text-green`}
      >
        <Check aria-hidden="true" size={16} strokeWidth={2.4} />
        Booked
      </p>
      <h1
        ref={focusHeading}
        tabIndex={-1}
        className="mt-1 font-display text-[2.75rem] leading-[1.1] font-bold text-au-red outline-none"
      >
        You&apos;re in!
      </h1>

      <DetailRows className="mt-3.5" labelWidth="narrow" rows={rows} />
      <p className="mt-2.5 text-sm leading-[1.4] text-slate">
        {successLine(remainingToday, dailyLimit, whenPhrase(booking.booking_date, today))}
      </p>

      <InviteFriendsButton variant="primary" fullWidth className="mt-4" booking={booking} />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          className={twoUpButton}
          onClick={() => downloadBookingIcs(booking, meta.where)}
        >
          <CalendarPlus aria-hidden="true" size={18} strokeWidth={1.8} />
          <span>Add to calendar</span>
        </button>
        <button type="button" className={twoUpButton} onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
