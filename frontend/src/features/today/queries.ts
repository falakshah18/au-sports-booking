import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { POLL_STAFF_LIVE_MS } from '@/lib/constants';
import { getTodayBoard, overrideBooking } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { BookingOverrideInput, RosterSlot, TodayBoard } from '@/lib/api/types';

/**
 * Today board for every sport (filtered by sport chip on the client so switching is instant).
 * Polls every 10 s (ADR-007, paused in background tabs); rosters are read from the same data, so
 * they stay in step.
 */
export function useTodayBoard() {
  return useQuery({
    queryKey: queryKeys.admin.today(),
    queryFn: ({ signal }) => getTodayBoard({}, { signal }),
    refetchInterval: POLL_STAFF_LIVE_MS,
    staleTime: 5_000,
  });
}

/**
 * The server's "now": `server_time` of the last response plus the time elapsed since it arrived,
 * so a stale device clock never decides whether No-show is allowed. Re-renders every `tickMs`.
 */
export function useServerNow(
  serverTime: string | undefined,
  receivedAt: number,
  tickMs = 5_000,
): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);
  if (!serverTime) return 0;
  return Date.parse(serverTime) + Math.max(0, tick - receivedAt);
}

export type OverrideVariables = BookingOverrideInput & { bookingId: string };

/** Moves one player between CONFIRMED and NO_SHOW in a cached board (the optimistic update). */
export function applyNoShow(board: TodayBoard, bookingId: string, noShow: boolean): TodayBoard {
  const delta = noShow ? 1 : -1;
  const patch = (slot: RosterSlot): RosterSlot => {
    if (!slot.players.some((p) => p.booking_id === bookingId)) return slot;
    const booked = slot.booked_count - delta;
    return {
      ...slot,
      booked_count: booked,
      spots_left: Math.max(slot.capacity - booked, 0),
      no_show_count: slot.no_show_count + delta,
      players: slot.players.map((p) =>
        p.booking_id === bookingId
          ? {
              ...p,
              status: noShow ? 'NO_SHOW' : 'CONFIRMED',
              no_show_at: noShow ? board.server_time : null,
            }
          : p,
      ),
    };
  };
  return {
    ...board,
    venues: board.venues.map((v) => ({ ...v, slots: v.slots.map(patch) })),
  };
}

/**
 * NO_SHOW / UNDO_NO_SHOW / CANCEL. No-show and undo update the board at once and roll back on
 * error; polls in flight are cancelled first so a stale response can't undo the change.
 * Every outcome refreshes the board, Home numbers and history.
 */
export function useOverrideBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, ...input }: OverrideVariables) => overrideBooking(bookingId, input),
    onMutate: async ({ bookingId, action }) => {
      if (action === 'CANCEL') return { previous: [] };
      await queryClient.cancelQueries({ queryKey: queryKeys.admin.bookingsAll });
      const previous = queryClient.getQueriesData<TodayBoard>({
        queryKey: queryKeys.admin.today(),
      });
      queryClient.setQueriesData<TodayBoard>({ queryKey: queryKeys.admin.today() }, (board) =>
        board ? applyNoShow(board, bookingId, action === 'NO_SHOW') : board,
      );
      return { previous };
    },
    onError: (_error, _variables, context) => {
      for (const [key, data] of context?.previous ?? []) queryClient.setQueryData(key, data);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.historyAll }),
      ]),
  });
}
