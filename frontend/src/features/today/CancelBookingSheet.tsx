import { useRef, useState } from 'react';
import { Banner, Button, Sheet, Textarea } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTimeRange } from '@/lib/time';
import {
  CANCEL_REASON_MAX_LENGTH,
  CANCEL_REASON_MIN_LENGTH,
  courtLabel,
  firstName,
  playerName,
  validCancelReason,
} from './boardModel';

export interface CancelBookingSheetProps {
  court: RosterCourt;
  slot: RosterSlot;
  /** The student who booked the court. */
  player: RosterPlayer;
  onCancel: (player: RosterPlayer, reason: string) => Promise<void>;
  onClose: () => void;
}

const CANCEL_REASON_ERROR = `Write the reason the student will see (${CANCEL_REASON_MIN_LENGTH} to ${CANCEL_REASON_MAX_LENGTH} characters).`;

/**
 * "Cancel this booking…" (quieter action on the booking). Needs a reason (R1), which the student
 * reads in the cancellation email: 5 to 500 characters they can see (H22), sent cleaned as the API
 * stores it. The booking goes back to their limit for today (booking-engine.md §4).
 */
export function CancelBookingSheet({
  court,
  slot,
  player,
  onCancel,
  onClose,
}: CancelBookingSheetProps) {
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ reason?: string; submit?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  /** A double-click must not send two cancels (and two emails) before the button disables. */
  const inFlight = useRef(false);
  const name = playerName(player);

  async function submit() {
    if (inFlight.current) return;
    const cleaned = validCancelReason(reason);
    if (cleaned === null) {
      setErrors({ reason: CANCEL_REASON_ERROR });
      return;
    }
    setErrors({});
    inFlight.current = true;
    setSubmitting(true);
    try {
      await onCancel(player, cleaned);
      onClose();
    } catch (error) {
      setErrors({ submit: getErrorMessage(error) });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  // A cancel already on its way keeps the sheet open: its 409 or 500 must be read, not lost.
  function close() {
    if (inFlight.current || submitting) return;
    onClose();
  }

  return (
    <Sheet
      open
      onClose={close}
      role="alertdialog"
      title={`Cancel ${firstName(name)}'s booking?`}
      description={`${courtLabel(court)}, ${formatTimeRange(slot.start, slot.end)}.${player.booked_by_staff ? ' A staff booking.' : ''} ${name} gets an email with your reason, and the booking goes back to their limit for today.`}
      footer={
        <>
          <Button variant="danger" loading={submitting} onClick={() => void submit()}>
            Cancel {firstName(name)}&apos;s booking
          </Button>
          <Button variant="secondary" disabled={submitting} onClick={close}>
            Keep booking
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 pt-2">
        {errors.submit && <Banner tone="danger" text={errors.submit} />}
        <Textarea
          label="Reason the student will see"
          hint="For example: the court needs repair. Keep it short and polite."
          value={reason}
          maxLength={CANCEL_REASON_MAX_LENGTH}
          onChange={(event) => setReason(event.target.value)}
          error={errors.reason}
          required
        />
      </div>
    </Sheet>
  );
}
