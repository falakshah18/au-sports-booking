import { CalendarPlus, Check } from 'lucide-react';
import { useCallback } from 'react';
import { SportPhoto } from '@/components/brand/SportPhoto';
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
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-au border border-line-strong bg-white px-3 ' +
  'text-[0.9375rem] leading-tight font-semibold text-ink shadow-[0_1px_2px_rgba(30,34,34,0.06)] transition-colors hover:border-ink';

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
  if (booking.player_count != null) {
    rows.push({
      label: 'People',
      value:
        booking.player_count === 1
          ? '1 (just you)'
          : `${booking.player_count} (you + ${booking.player_count - 1})`,
    });
  }

  return (
    // Phones: one column, the photo full bleed at the top. Desktop: the photo on the left at
    // about its real size (AU's photos are 400px wide), the result and the actions on the right.
    <div className="mx-auto flex max-w-lg flex-col items-stretch pb-28 lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-start lg:gap-x-14 lg:pb-12">
      {meta.photo && (
        // Phones: full bleed and up under the status bar (main has 20px sides and a top padding).
        // Wider screens: a contained picture with 2px corners.
        <figure className="max-md:-mx-5 max-md:-mt-[max(1.75rem,calc(env(safe-area-inset-top)+0.75rem))] lg:sticky lg:top-28">
          {/* 262px as designed, a little less on shorter phones so Add to calendar and Done stay
              above the Undo toast (it sits over the bottom tabs for 3 minutes). */}
          <div className="relative h-[clamp(11rem,calc(100dvh-41.5rem),16.375rem)] overflow-hidden md:h-[16.375rem] md:rounded-au lg:h-auto lg:aspect-[8/7]">
            <SportPhoto sportName={booking.sport_name} loading="eager" />
            {/* Only overlay allowed on a photo: a dark top gradient for the status bar (SPEC §2). */}
            <div
              aria-hidden="true"
              className="absolute inset-x-0 top-0 h-20 bg-linear-to-b from-[rgba(20,22,26,0.45)] to-[rgba(20,22,26,0)] lg:hidden"
            />
          </div>
          <figcaption className="flex justify-between gap-3 pt-2 text-[0.78125rem] leading-[1.4] text-slate max-md:px-5">
            <span>{meta.caption}</span>
            <span className="shrink-0">Photo: Ahmedabad University</span>
          </figcaption>
        </figure>
      )}

      <div className="min-w-0">
        <p
          className={`${meta.photo ? 'mt-[22px] lg:mt-0' : 'lg:pt-4'} flex items-center gap-1.5 text-sm font-semibold text-green`}
        >
          <Check aria-hidden="true" size={16} strokeWidth={2.4} />
          Booked
        </p>
        <h1
          ref={focusHeading}
          tabIndex={-1}
          className="mt-1 font-display text-[2.5rem] leading-[1.1] font-normal tracking-[-0.01em] text-ink outline-none lg:text-[3rem]"
        >
          You&apos;re in!
        </h1>

        <DetailRows className="mt-3.5 lg:mt-5" labelWidth="narrow" rows={rows} />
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
    </div>
  );
}
