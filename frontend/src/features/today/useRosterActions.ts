import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '@/auth/useSession';
import { useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import { queryKeys } from '@/lib/api/queryKeys';
import type { RosterPlayer, RosterSlot, TodayBoard } from '@/lib/api/types';
import { formatTime } from '@/lib/time';
import { canUndoNoShow, firstName, playerName } from './boardModel';
import { useOverrideBooking } from './queries';

export const UNDO_SLOT_FULL_MESSAGE = "That spot has been taken, so the no-show can't be undone.";
/** G17: from midnight IST the no-show of that day's game stays. */
export const UNDO_DAY_OVER_MESSAGE =
  "The day of this game is over, so the no-show can't be undone any more.";
export const UNDO_ALREADY_BOOKED_MESSAGE =
  "This player already has another spot at this time, so the no-show can't be undone.";

/** 403s the session handler answers itself (refetch `/me`, one toast, go Home). */
function isAccessDenied(error: unknown): boolean {
  return isApiError(error, 'FORBIDDEN') || isApiError(error, 'FORBIDDEN_ROLE');
}

/**
 * The sentence for a refused UNDO_NO_SHOW (api-design.md, decision G17). `dayOver` = the server's
 * clock has passed midnight of the game's day.
 */
export function undoRefusedMessage(error: unknown, dayOver: boolean): string {
  if (isApiError(error, 'SLOT_FULL')) return UNDO_SLOT_FULL_MESSAGE;
  if (isApiError(error, 'ALREADY_BOOKED_THIS_SLOT')) return UNDO_ALREADY_BOOKED_MESSAGE;
  if (isApiError(error, 'SLOT_UNAVAILABLE')) {
    const reason = (error.details as { block_reason?: unknown } | undefined)?.block_reason;
    return typeof reason === 'string' && reason
      ? `That time is closed now (${reason}), so the no-show can't be undone.`
      : "That court is closed now, so the no-show can't be undone.";
  }
  if (isApiError(error, 'INVALID_OVERRIDE')) {
    if (dayOver) return UNDO_DAY_OVER_MESSAGE;
    // During the day the code covers several cases (the student's access ended, someone else
    // changed the booking first); the API's sentence says which.
    return error.message || getErrorMessage(error);
  }
  // 404 NOT_FOUND and anything else: the plain sentence; the board refetches either way.
  return getErrorMessage(error);
}

/**
 * No-show (with an Undo toast), undo no-show and cancel-with-reason for one player.
 * Lives at page level so the toast's Undo still works after the roster panel/sheet is closed.
 */
export function useRosterActions() {
  const toast = useToast();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const override = useOverrideBooking();
  /** Bookings whose undo was refused because the freed spot was re-booked (409 SLOT_FULL). */
  const [undoRefused, setUndoRefused] = useState<ReadonlySet<string>>(() => new Set());

  /** The server's clock now: the board's `server_time` plus the time since it arrived. */
  function serverNow(): number {
    const state = queryClient.getQueryState<TodayBoard>(queryKeys.admin.today());
    return state?.data
      ? Date.parse(state.data.server_time) + Math.max(0, Date.now() - state.dataUpdatedAt)
      : Date.now();
  }

  async function undoNoShow(player: RosterPlayer, slot: Pick<RosterSlot, 'start'>) {
    try {
      await override.mutateAsync({ bookingId: player.booking_id, action: 'UNDO_NO_SHOW' });
      toast.show({
        id: `no-show-${player.booking_id}`,
        message: `No-show undone. ${playerName(player)} has their spot back.`,
        icon: CircleCheck,
      });
    } catch (error) {
      if (isAccessDenied(error)) return;
      if (isApiError(error, 'SLOT_FULL')) {
        setUndoRefused((current) => new Set(current).add(player.booking_id));
      }
      toast.show({
        id: `no-show-${player.booking_id}`,
        message: undoRefusedMessage(error, !canUndoNoShow(slot, serverNow())),
        tone: 'danger',
      });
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
        action: { label: 'Undo', onClick: () => void undoNoShow(player, slot) },
      });
    } catch (error) {
      if (isAccessDenied(error)) return;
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
