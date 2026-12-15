import { CircleCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '@/auth/useSession';
import { useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { RosterPlayer, RosterSlot } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { firstName } from './boardModel';
import { useOverrideBooking } from './queries';

export const UNDO_SLOT_FULL_MESSAGE = "That spot has been taken, so the no-show can't be undone.";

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
        message: `No-show undone. ${player.full_name} has their spot back.`,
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
      } else {
        toast.show({ message: getErrorMessage(error, { context: 'undoNoShow' }), tone: 'danger' });
      }
    }
  }

  async function markNoShow(player: RosterPlayer, slot: RosterSlot) {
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
        message: `${player.full_name} marked as no-show`,
        icon: UserX,
        action: { label: 'Undo', onClick: () => void undoNoShow(player) },
      });
    } catch (error) {
      const message = isApiError(error, 'NO_SHOW_TOO_EARLY')
        ? `You can mark a no-show from ${formatTime(slot.no_show_allowed_from)}, ${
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
      message: `Booking cancelled. ${firstName(player.full_name)} will get an email.`,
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
