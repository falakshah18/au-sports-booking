import { CircleCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '@/auth/useSession';
import { useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { firstName, playerName } from './boardModel';
import { useOverrideBooking } from './queries';

export const UNDO_SLOT_FULL_MESSAGE = "That spot has been taken, so the no-show can't be undone.";
export const UNDO_GAME_OVER_MESSAGE =
  'This game has finished, so the no-show can no longer be undone.';

/**
 * No-show (with an Undo toast), undo no-show and cancel-with-reason for one player.
 * Lives at page level so the toast's Undo still works after the roster panel/sheet is closed.
 */
export function useRosterActions() {
  const toast = useToast();
  const { me } = useSession();
  const override = useOverrideBooking();
  /** Bookings whose undo was refused because the freed spot was re-booked (409 SLOT_FULL). */
  const [undoRefused, setUndoRefused] = useState<ReadonlySet<string>>(() => new Set());

  async function undoNoShow(player: RosterPlayer) {
    try {
      await override.mutateAsync({ bookingId: player.booking_id, action: 'UNDO_NO_SHOW' });
      toast.show({
        id: `no-show-${player.booking_id}`,
        message: `No-show undone. ${playerName(player)} has their spot back.`,
        icon: CircleCheck,
      });
    } catch (error) {
      if (isApiError(error, 'SLOT_FULL')) {
        setUndoRefused((current) => new Set(current).add(player.booking_id));
        toast.show({
          id: `no-show-${player.booking_id}`,
          message: UNDO_SLOT_FULL_MESSAGE,
          tone: 'danger',
        });
      } else if (isApiError(error, 'INVALID_OVERRIDE')) {
        toast.show({ message: UNDO_GAME_OVER_MESSAGE, tone: 'danger' });
      } else {
        // 404 NOT_FOUND and ALREADY_BOOKED_THIS_SLOT use the server's sentence; the board refetches.
        toast.show({ message: getErrorMessage(error), tone: 'danger' });
      }
    }
  }

  /** `nowMs` is the server's now, so the Undo toast lasts until the slot ends. */
  async function markNoShow(player: RosterPlayer, slot: RosterSlot, nowMs: number) {
    try {
      await override.mutateAsync({ bookingId: player.booking_id, action: 'NO_SHOW' });
      setUndoRefused((current) => {
        if (!current.has(player.booking_id)) return current;
        const next = new Set(current);
        next.delete(player.booking_id);
        return next;
      });
      toast.show({
        id: `no-show-${player.booking_id}`,
        message: `${playerName(player)} marked as no-show`,
        icon: UserX,
        duration: Math.max(8_000, Date.parse(slot.end) - nowMs),
        action: { label: 'Undo', onClick: () => void undoNoShow(player) },
      });
    } catch (error) {
      const allowedFrom =
        isApiError(error, 'NO_SHOW_TOO_EARLY') &&
        typeof (error.details as { allowed_from?: unknown } | undefined)?.allowed_from === 'string'
          ? (error.details as { allowed_from: string }).allowed_from
          : slot.no_show_allowed_from;
      const message = isApiError(error, 'NO_SHOW_TOO_EARLY')
        ? `You can mark a no-show from ${formatTime(allowedFrom)}, ${
            me?.settings.no_show_after_mins ?? 10
          } minutes after the start.`
        : getErrorMessage(error);
      toast.show({ message, tone: 'danger' });
    }
  }

  /** Throws on failure so the cancel sheet can show the problem next to the form. */
  async function cancelBooking(player: RosterPlayer, reason: string) {
    await override.mutateAsync({ bookingId: player.booking_id, action: 'CANCEL', reason });
    toast.show({
      message: `Booking cancelled. ${firstName(playerName(player))} will get an email.`,
      icon: CircleCheck,
      tone: 'success',
    });
  }

  return {
    markNoShow,
    undoNoShow,
    cancelBooking,
    /** Booking id of the override in flight (to show a spinner on that row). */
    pendingBookingId: override.isPending ? override.variables?.bookingId : undefined,
    undoRefused,
  };
}

export type RosterActions = ReturnType<typeof useRosterActions>;
