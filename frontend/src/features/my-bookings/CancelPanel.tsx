import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { Banner, Button, useToast } from '@/components/ui';
import { isApiError, useCancelBooking } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { Booking } from '@/lib/api/types';
import { formatTime, formatTimeShort } from '@/lib/time';
import { cancelErrorMessage, undoToastId } from '@/features/booking/bookingUtils';

export interface CancelPanelProps {
  booking: Booking;
  /** Id for `aria-controls` on the row's Cancel button. */
  id: string;
  /** "Keep it" or Escape: close and give focus back to the row's Cancel button. */
  onKeep: () => void;
  /** The booking is gone (cancelled, or can no longer be cancelled): close the panel. */
  onDone: () => void;
  className?: string;
}

/** Errors that mean "this can't be cancelled any more": close and explain in a toast. */
const FINAL_ERRORS = [
  'CANCELLATION_WINDOW_CLOSED',
  'BOOKING_ALREADY_CANCELLED',
  'FEATURE_DISABLED',
  'NOT_FOUND',
] as const;

/**
 * S10 in AU Native (handoff SPEC §4.8): an inline stone panel inside the booking's row instead of
 * a sheet. "Cancel this booking?" / "Court 3 at 7 PM goes back to Available and you get the booking
 * back." / "Cancel booking" | "Keep it". Focus starts on "Keep it", the safe choice.
 */
export function CancelPanel({ booking, id, onKeep, onDone, className }: CancelPanelProps) {
  const toast = useToast();
  const cancel = useCancelBooking();
  const keepRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // Both clicks of a double-click arrive before the button re-renders as busy: send one cancel.
  const inFlight = useRef(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const keepLatest = useRef<() => void>(() => {});
  useEffect(() => {
    keepLatest.current = keep;
  });

  useEffect(() => {
    keepRef.current?.focus();
    // Escape works like "Keep it", but only one from inside the panel (the listener is on the
    // panel's own element, so only keys from its DOM reach it) that nothing used first. It took every Escape that reached it: one that
    // closed the user menu (which marks its Escape used, listening first) closed the panel too
    // (round 5b, as staff-r4-6 in the Block courts panel). Marked used here in turn, so the install
    // card and other listeners further out leave it alone.
    const panel = panelRef.current;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      keepLatest.current();
    }
    panel?.addEventListener('keydown', onKeyDown);
    return () => panel?.removeEventListener('keydown', onKeyDown);
  }, []);

  const time = formatTime(booking.start_time);

  function keep() {
    // Ignored while the cancel is being sent, so its result is always shown.
    if (inFlight.current) return;
    cancel.reset();
    onKeep();
  }

  function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    cancel.mutate(
      { bookingId: booking.id },
      {
        onSuccess: () => {
          // Its "Booked. Undo within 3 min" toast would only say "too late" now.
          toast.dismiss(undoToastId(booking.id));
          toast.show({ message: `Your ${time} booking is cancelled.`, icon: CircleCheck });
          onDone();
        },
        onError: (error) => {
          if (FINAL_ERRORS.some((code) => isApiError(error, code))) {
            toast.dismiss(undoToastId(booking.id));
            toast.show({ message: cancelErrorMessage(error), icon: CircleAlert, tone: 'danger' });
            onDone();
          }
        },
        onSettled: () => {
          inFlight.current = false;
        },
      },
    );
  }

  return (
    <div
      id={id}
      role="group"
      aria-labelledby={titleId}
      ref={panelRef}
      className={cn('@container rounded-au bg-offwhite px-3 pt-3 pb-2.5', className)}
    >
      <p id={titleId} className="text-[0.9375rem] font-semibold text-ink">
        Cancel this booking?
      </p>
      <p className="mt-0.5 text-[0.84375rem] leading-[1.4] text-charcoal">
        {booking.venue_name} at {formatTimeShort(booking.start_time)} goes back to Available and you
        get the booking back.
      </p>
      {cancel.isError && (
        <Banner
          tone="danger"
          className="mt-2.5 rounded-au"
          text={cancelErrorMessage(cancel.error)}
        />
      )}
      {/* Side by side when there is room, else one above the other: in the card's narrow column
          on a 320px phone at 130% text "Cancel booking" ran out of its half (raters, 22 Dec). */}
      <div className="mt-2.5 grid grid-cols-1 gap-2 @[17rem]:grid-cols-2">
        <Button
          variant="secondary"
          size="sm"
          loading={cancel.isPending}
          onClick={confirm}
          className="border-au-red! text-au-red!"
        >
          Cancel booking
        </Button>
        <button
          ref={keepRef}
          type="button"
          onClick={keep}
          disabled={cancel.isPending}
          className="inline-flex min-h-11 items-center justify-center rounded-au bg-ink px-4 text-[0.90625rem] font-semibold text-white transition-colors select-none hover:bg-charcoal active:bg-charcoal disabled:cursor-not-allowed disabled:opacity-50"
        >
          Keep it
        </button>
      </div>
    </div>
  );
}
