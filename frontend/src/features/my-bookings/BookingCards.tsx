import { useEffect, useId, useRef, type ReactNode } from 'react';
import { SportMark, type SportMarkMode } from '@/components/brand/SportMark';
import { SportPhoto } from '@/components/brand/SportPhoto';
import { sportMeta } from '@/components/brand/sportMeta';
import { ButtonLink } from '@/components/ui';
import type { Booking, IsoDate } from '@/lib/api/types';
import { officeReasonForStudent } from '@/lib/cancellationReason';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/time';
import { formatSlotRange, type CancelInfo } from '@/features/booking/bookingUtils';
import { InviteFriendsButton } from '@/features/booking/InviteFriendsButton';
import { dayHeading, officeSignOff } from './bookingDays';
import { CancelPanel } from './CancelPanel';

/* ───────────────────────────── Day groups ───────────────────────────── */

/** One day: the eyebrow ("TODAY, SATURDAY 19 DECEMBER") and its rows. */
export function DayGroup({
  date,
  today,
  children,
}: {
  date: IsoDate;
  today: IsoDate | undefined;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <li className="mt-6 first:mt-0">
      <h2 id={headingId} className="mb-2 text-[0.8125rem] font-semibold text-slate">
        {dayHeading(date, today)}
      </h2>
      <ul aria-labelledby={headingId} className="flex flex-col gap-2">
        {children}
      </ul>
    </li>
  );
}

/* ───────────────────────────── Row parts ───────────────────────────── */

const TIME =
  'font-display text-[1.25rem] leading-[1.15] font-normal [font-variant-numeric:lining-nums]';

function Row({
  booking,
  mark = 'line',
  children,
  after,
}: {
  booking: Booking;
  mark?: SportMarkMode;
  children: ReactNode;
  /** Under the picture and the words, across the whole card (the cancel panel). */
  after?: ReactNode;
}) {
  return (
    // 3.5rem, like the picture: in px the column stayed 56px while the picture grew with larger
    // text and spilled over the words (raters, 22 Dec 2026).
    <li className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3.5 rounded-au border border-line bg-white p-3">
      <SportThumb sportName={booking.sport_name} mode={mark} />
      <div className="min-w-0">{children}</div>
      {after}
    </li>
  );
}

/** The sport's AU photo as a 56px square (greyed for a cancelled booking); its mark without one. */
function SportThumb({ sportName, mode }: { sportName: string; mode: SportMarkMode }) {
  const { photo } = sportMeta(sportName);
  if (!photo) return <SportMark sportName={sportName} size={56} mode={mode} />;
  return (
    <span
      className={cn(
        'block size-14 overflow-hidden rounded-[4px]',
        mode === 'off' && 'opacity-45 grayscale',
      )}
    >
      <SportPhoto sportName={sportName} zoomed width={56} height={56} sizes="104px" />
    </span>
  );
}

function Where({ sportName }: { sportName: string }) {
  const where = sportMeta(sportName).where;
  return where ? <p className="text-[0.84375rem] text-slate">{where}</p> : null;
}

function GroupSize({ playerCount }: { playerCount: number | null }) {
  if (playerCount == null) return null;
  return (
    <p className="text-[0.84375rem] text-slate">
      Group size: {playerCount}{' '}
      {playerCount === 1 ? 'person (just you)' : `people (you + ${playerCount - 1})`}
    </p>
  );
}

/** "CANCELLED BY OFFICE" (danger) / "CANCELLED" / "PLAYED" (slate). */
function StatusLabel({ tone, children }: { tone: 'danger' | 'slate'; children: ReactNode }) {
  return (
    <p
      className={cn(
        'text-[0.8125rem] font-semibold',
        tone === 'danger' ? 'text-danger' : 'text-slate',
      )}
    >
      {children}
    </p>
  );
}

/**
 * The office's reason with a 2px AU Red rule; plain text is quoted and signed "Sports office, 18
 * Dec" (the day the office cancelled it, or "Sports office" when the booking has no date).
 */
function OfficeReason({
  reason,
  cancelledAt,
  today,
}: {
  reason: string | null;
  cancelledAt: string | null;
  today: IsoDate | undefined;
}) {
  const { text, quoted } = officeReasonForStudent(reason);
  return (
    <div className="mt-2 border-l-2 border-au-red pl-2.5 text-sm leading-[1.4] text-ink">
      {quoted ? (
        <figure>
          <blockquote>
            <p>“{text}”</p>
          </blockquote>
          <figcaption className="text-[0.78125rem] text-slate">
            {officeSignOff(cancelledAt, today)}
          </figcaption>
        </figure>
      ) : (
        <p>{text}</p>
      )}
    </div>
  );
}

/* ───────────────────────────── Upcoming (S09) ───────────────────────────── */

export interface UpcomingBookingRowProps {
  booking: Booking;
  /** null while the server clock is unknown. */
  info: CancelInfo | null;
  serverNow: number | undefined;
  /** This row's inline "Cancel this booking?" panel is open. */
  cancelOpen: boolean;
  onCancelOpen: (open: boolean) => void;
  /** Called after the booking was cancelled (or can't be any more) and the panel closed. */
  onCancelled: () => void;
}

/** "6:00 – 7:00 PM" / "Badminton, Court 2" / where / cancellation line / Invite friends · Cancel. */
export function UpcomingBookingRow({
  booking,
  info,
  serverNow,
  cancelOpen,
  onCancelOpen,
  onCancelled,
}: UpcomingBookingRowProps) {
  const timeId = useId();
  const panelId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const started = serverNow !== undefined && serverNow >= Date.parse(booking.start_time);
  const ended = serverNow !== undefined && serverNow >= Date.parse(booking.end_time);
  // Sharing remains useful while the court booking is in progress. Only hide it after the
  // full booking duration ends (24 Dec 2026).
  const canInvite = !ended;
  const canCancel = info?.canCancel ?? false;

  let cancelLine: string | null = null;
  if (info) {
    if (!info.enabled) {
      cancelLine = "Cancelling yourself is turned off. If you can't come, tell the sports office.";
    } else if (info.canCancel && !info.graceOnly && info.cancelUntil !== null) {
      cancelLine = info.untilStart
        ? `Cancellation any time before it starts at ${formatTime(info.cancelUntil)}`
        : `Cancellation until ${formatTime(info.cancelUntil)}`;
    } else if (info.graceOnly) {
      cancelLine = `Booked by mistake? You can still undo it until ${formatTime(info.undoUntil)}`;
    } else if (started) {
      cancelLine = 'Your game has started.';
    } else if (info.cancelUntil !== null && !info.untilStart) {
      cancelLine =
        "It's too late to cancel this booking yourself. If you can't come, tell the sports office.";
    }
  }

  // "Keep it" closes the panel: once Cancel is back on screen, it gets the focus again.
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!cancelOpen && returnFocus.current) {
      returnFocus.current = false;
      cancelRef.current?.focus();
    }
  }, [cancelOpen]);

  function keep() {
    returnFocus.current = true;
    onCancelOpen(false);
  }

  return (
    <Row
      booking={booking}
      after={
        // The whole card width: in the text column it was too narrow on a 320px phone at 130%
        // text (raters, 22 Dec 2026).
        cancelOpen &&
        canCancel && (
          <CancelPanel
            booking={booking}
            id={panelId}
            onKeep={keep}
            onDone={onCancelled}
            className="col-span-2"
          />
        )
      }
    >
      <h3 id={timeId} className={cn(TIME, 'text-ink')}>
        {formatSlotRange(booking.start_time, booking.end_time)}
      </h3>
      <p className="mt-[3px] text-[0.9375rem] text-ink">
        {booking.sport_name}, {booking.venue_name}
      </p>
      <Where sportName={booking.sport_name} />
      <GroupSize playerCount={booking.player_count} />
      {cancelLine && <p className="mt-1 text-[0.84375rem] text-slate">{cancelLine}</p>}
      {(canInvite || canCancel) && !cancelOpen && (
        <div className="flex flex-wrap gap-x-[22px]">
          {canInvite && (
            <InviteFriendsButton
              booking={booking}
              variant="ghost"
              size="sm"
              className="min-h-11! gap-1.5! px-0! py-0! text-[0.9375rem]! hover:bg-transparent! hover:underline active:bg-transparent!"
            />
          )}
          {canCancel && (
            <button
              ref={cancelRef}
              type="button"
              aria-describedby={timeId}
              aria-expanded={false}
              aria-controls={panelId}
              onClick={() => onCancelOpen(true)}
              className="inline-flex min-h-11 items-center rounded-au text-[0.9375rem] font-semibold text-ink hover:underline"
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </Row>
  );
}

/* ───────────────────────────── Cancelled ───────────────────────────── */

/**
 * Cancelled by the office (`CANCELLED_BY_ADMIN`) or by the student (`CANCELLED_BY_USER`): grey
 * mark, the label, the time struck through and the court in slate (5.9:1, never the prototype's
 * #8A8580), the office's reason quoted, and on Upcoming "Book another time".
 */
export function CancelledBookingRow({
  booking,
  bookAgain = false,
  today,
}: {
  booking: Booking;
  /** Offer "Book another time" (office cancellations shown on Upcoming). */
  bookAgain?: boolean;
  /** The server's IST date, so the sign-off adds a year only for another year. */
  today?: IsoDate;
}) {
  const byOffice = booking.status === 'CANCELLED_BY_ADMIN';
  return (
    <Row booking={booking} mark="off">
      <StatusLabel tone={byOffice ? 'danger' : 'slate'}>
        {byOffice ? 'Cancelled by the Sports Office' : 'Cancelled'}
      </StatusLabel>
      <h3 className={cn(TIME, 'mt-0.5 text-slate line-through decoration-1')}>
        {formatSlotRange(booking.start_time, booking.end_time)}
      </h3>
      <p className="text-sm text-slate">
        {booking.sport_name}, {booking.venue_name}
      </p>
      {byOffice && (
        <OfficeReason
          reason={booking.cancellation_reason}
          cancelledAt={booking.cancelled_at}
          today={today}
        />
      )}
      {bookAgain && (
        <ButtonLink
          // BookPage ignores a day that is past or not open yet and shows today instead.
          to={`/book?sport=${booking.sport_id}&date=${booking.booking_date}`}
          variant="secondary"
          size="sm"
          className="mt-2.5"
        >
          Book another time
        </ButtonLink>
      )}
    </Row>
  );
}

/* ───────────────────────────── Past ───────────────────────────── */

/** Past item: Played, or the cancelled row (with the office's reason). */
export function PastBookingRow({ booking, today }: { booking: Booking; today?: IsoDate }) {
  if (booking.status !== 'CONFIRMED')
    return <CancelledBookingRow booking={booking} today={today} />;
  return (
    <Row booking={booking}>
      <StatusLabel tone="slate">Played</StatusLabel>
      <h3 className={cn(TIME, 'mt-0.5 text-ink')}>
        {formatSlotRange(booking.start_time, booking.end_time)}
      </h3>
      <p className="mt-[3px] text-[0.9375rem] text-ink">
        {booking.sport_name}, {booking.venue_name}
      </p>
      <Where sportName={booking.sport_name} />
      <GroupSize playerCount={booking.player_count} />
    </Row>
  );
}
