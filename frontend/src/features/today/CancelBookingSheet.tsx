import { useState } from 'react';
import { Banner, Button, Sheet, Textarea } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTimeRange } from '@/lib/time';
import { courtLabel, firstName } from './boardModel';

export interface CancelBookingSheetProps {
  court: RosterCourt;
  slot: RosterSlot;
  /** The student who booked the court. */
  player: RosterPlayer;
  onCancel: (player: RosterPlayer, reason: string) => Promise<void>;
  onClose: () => void;
}

const MAX_REASON = 200;

/**
 * "Cancel this booking…" (quieter action on the booking). Needs a reason, which the student reads
 * in the cancellation email; the booking goes back to their limit for today (booking-engine.md §4).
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

  async function submit() {
    if (submitting) return;
    if (!reason.trim()) {
      setErrors({ reason: 'Write the reason the student will see.' });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await onCancel(player, reason.trim());
      onClose();
    } catch (error) {
      setErrors({ submit: getErrorMessage(error) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title={`Cancel ${firstName(player.full_name)}'s booking?`}
      description={`${courtLabel(court)}, ${formatTimeRange(slot.start, slot.end)}. ${player.full_name} gets an email with your reason, and the booking goes back to their limit for today.`}
      footer={
        <>
          <Button variant="danger" loading={submitting} onClick={() => void submit()}>
            Cancel {firstName(player.full_name)}&apos;s booking
          </Button>
          <Button variant="secondary" onClick={onClose}>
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
          maxLength={MAX_REASON}
          onChange={(event) => setReason(event.target.value)}
          error={errors.reason}
          required
        />
      </div>
    </Sheet>
  );
}
