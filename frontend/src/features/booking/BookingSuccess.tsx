import { CalendarPlus, Check, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { SportPhoto } from '@/components/brand/SportPhoto';
import { sportMeta } from '@/components/brand/sportMeta';
import { useCloseOnBack } from '@/components/ui/useCloseOnBack';
import type { Booking, IsoDate } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { successDay, successLine } from './bookingCopy';
import { courtWithSport, formatSlotRange, whenPhrase } from './bookingUtils';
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
  /**
   * End of the undo window (epoch ms), or null when it can't be undone. While it lasts the page
   * offers "Undo booking" (the toast only shows for a few seconds).
   */
  undoUntil?: number | null;
  /**
   * The undo window itself (ms), worked out from the server's own timestamps. Without it the
   * countdown is measured against this device's clock, which may be minutes off the server's.
   */
  undoDurationMs?: number;
  onUndo?: () => void;
  /** The undo is being sent. */
  undoing?: boolean;
}

/* Secondary look at 15.5px for the 2-up row (SPEC §3: "15.5 in a 2-up row"); 52px like Invite. */
const twoUpButton =
  'inline-flex min-h-13 items-center justify-center gap-2 rounded-au border border-line-strong bg-white px-3 ' +
  'text-[0.9375rem] leading-tight font-semibold text-ink shadow-[0_1px_2px_rgba(30,34,34,0.06)] transition-colors hover:border-ink';

/**
 * S07 "You're in!" in AU Native (SPEC §4.7): AU's photo of the venue, "Booked", the details,
 * then Invite friends, Add to calendar and Done. The page shows a 10-second Undo toast; after it, "Undo booking until {time}" here keeps the rest of the undo window.
 */
export function BookingSuccess({
  booking,
  today,
  onDone,
  remainingToday,
  dailyLimit,
  undoUntil = null,
  undoDurationMs,
  onUndo,
  undoing = false,
}: BookingSuccessProps) {
  // Back (Android, a swipe) returns to the board instead of leaving the page. It takes over the
  // confirm sheet's history entry, so no extra Back is needed (useCloseOnBack).
  useCloseOnBack(true, onDone);
  const canUndo = useUntil(undoUntil, undoDurationMs) && Boolean(onUndo);
  // Move focus to the heading so screen readers announce the result (the sheet just closed).
  const focusHeading = useCallback((element: HTMLHeadingElement | null) => {
    element?.focus();
  }, []);

  const meta = sportMeta(booking.sport_name);
  const rows: DetailRowsItem[] = [
    { label: 'Court', value: courtWithSport(booking.sport_name, booking.venue_name) },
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
    <div className="mx-auto flex max-w-lg flex-col items-stretch pb-8 lg:mx-0 lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-start lg:gap-x-14 lg:pb-12">
      {meta.photo && (
        // Phones: full bleed and up under the status bar (main has 20px sides and a top padding).
        // Wider screens: a contained picture with 2px corners. Screens under 640px tall (an
        // iPhone SE, any phone held sideways) leave it out, so "You're in!" and the actions are
        // on the first screen (raters, 22 Dec 2026).
        <figure className="max-md:-mx-5 max-md:-mt-[max(1.75rem,calc(env(safe-area-inset-top)+0.75rem))] lg:sticky lg:top-28 [@media(max-height:640px)]:hidden">
          {/* 262px as designed, less on shorter phones so the actions stay on screen. */}
          <div className="relative h-[clamp(8rem,calc(100dvh-36rem),16.375rem)] overflow-hidden md:h-[16.375rem] md:rounded-au lg:h-auto lg:aspect-[8/7]">
            <SportPhoto sportName={booking.sport_name} loading="eager" />
            {/* Only overlay allowed on a photo: a dark top gradient for the status bar (SPEC §2). */}
            <div
              aria-hidden="true"
              className="absolute inset-x-0 top-0 h-20 bg-linear-to-b from-[rgba(20,22,26,0.45)] to-[rgba(20,22,26,0)] lg:hidden"
            />
          </div>
          <figcaption className="flex justify-between gap-3 pt-2 text-[0.78125rem] leading-[1.4] text-slate max-md:px-5">
            <span className="min-w-0 truncate">{meta.caption}</span>
            <span className="shrink-0">Photo: Ahmedabad University</span>
          </figcaption>
        </figure>
      )}

      <div className="min-w-0">
        <p
          className={`${meta.photo ? 'mt-[22px] lg:mt-0 [@media(max-height:640px)]:mt-0' : 'lg:pt-4'} flex items-center gap-1.5 text-sm font-semibold text-green`}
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
          {successLine(
            remainingToday,
            dailyLimit,
            whenPhrase(booking.booking_date, today),
            booking.sport_name,
          )}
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
        {canUndo && undoUntil !== null && (
          <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-sm text-slate">
            Changed your mind?
            <button
              type="button"
              onClick={onUndo}
              aria-disabled={undoing || undefined}
              className="inline-flex min-h-11 items-center gap-1 font-semibold text-au-red underline-offset-2 hover:underline aria-disabled:opacity-50"
            >
              <Undo2 aria-hidden="true" size={16} strokeWidth={2} />
              Undo booking
            </button>
            <span>until {formatTime(new Date(undoUntil).toISOString())}</span>
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * True for the life of the window: a timer marks it ended (the clock is read in the effect, not
 * during render). `durationMs` is the window as the server worked it out; without it the end is
 * measured against this device's clock, which may be minutes off.
 */
function useUntil(until: number | null, durationMs?: number): boolean {
  const [ended, setEnded] = useState<string | null>(null);
  // Both ends of the window, so a re-render never restarts the timer for the same booking.
  const key = until === null ? null : `${until}:${durationMs ?? ''}`;
  useEffect(() => {
    if (key === null || until === null) return;
    const remaining = durationMs ?? Math.max(0, until - Date.now());
    const timer = window.setTimeout(() => setEnded(key), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [key, until, durationMs]);
  if (durationMs !== undefined && durationMs <= 0) return false;
  return key !== null && ended !== key;
}
