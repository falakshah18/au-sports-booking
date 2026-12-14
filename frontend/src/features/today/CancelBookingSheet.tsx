import { useRef, useState } from 'react';
import { Banner, Button, Radio, RadioGroup, Sheet, Textarea } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTimeRange } from '@/lib/time';
import {
  CANCEL_REASON_MAX_LENGTH,
  CANCEL_REASON_MIN_LENGTH,
  courtLabel,
  firstName,
  playerMeta,
  playerName,
  validCancelReason,
} from './boardModel';

export interface CancelBookingSheetProps {
  court: RosterCourt;
  slot: RosterSlot;
  /** CONFIRMED players who can still be cancelled. */
  players: RosterPlayer[];
  onCancel: (player: RosterPlayer, reason: string) => Promise<void>;
  onClose: () => void;
}

const CANCEL_REASON_ERROR = `Write the reason the student will see (${CANCEL_REASON_MIN_LENGTH} to ${CANCEL_REASON_MAX_LENGTH} characters).`;

/**
 * "Cancel a booking…" (quieter action on the roster). Needs a reason (R1), which the student reads
 * in the cancellation email: 5 to 500 characters they can see (H22), sent cleaned as the API
 * stores it. The spot goes back to their limit for today (booking-engine.md §4).
 */
export function CancelBookingSheet({
  court,
  slot,
  players,
  onCancel,
  onClose,
}: CancelBookingSheetProps) {
  const [playerId, setPlayerId] = useState(players.length === 1 ? players[0].booking_id : '');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ player?: string; reason?: string; submit?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  /** A double-click must not send two cancels (and two emails) before the button disables. */
  const inFlight = useRef(false);
  const player = players.find((p) => p.booking_id === playerId);

  async function submit() {
    if (inFlight.current) return;
    const next: typeof errors = {};
    const cleaned = validCancelReason(reason);
    if (!player) next.player = 'Pick whose booking to cancel.';
    if (cleaned === null) next.reason = CANCEL_REASON_ERROR;
    setErrors(next);
    if (!player || cleaned === null) return;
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

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title="Cancel a booking"
      description={`${courtLabel(court)}, ${formatTimeRange(slot.start, slot.end)}. The student gets an email with your reason, and the booking goes back to their limit for today.`}
      footer={
        <>
          <Button variant="danger" loading={submitting} onClick={() => void submit()}>
            {player ? `Cancel ${firstName(playerName(player))}'s booking` : 'Cancel booking'}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Keep booking
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 pt-2">
        {errors.submit && <Banner tone="danger" text={errors.submit} />}
        <RadioGroup legend="Whose booking?" error={errors.player}>
          {players.map((p) => (
            <Radio
              key={p.booking_id}
              name="cancel-player"
              value={p.booking_id}
              checked={playerId === p.booking_id}
              onChange={() => setPlayerId(p.booking_id)}
              label={playerName(p)}
              description={playerMeta(p)}
              className="rounded-xl border border-line px-4 has-[:checked]:border-au-red has-[:checked]:bg-au-red-tint/60"
            />
          ))}
        </RadioGroup>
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
