import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { POLL_STAFF_LIVE_MS } from '@/lib/constants';
import { usePollWhileOnline } from '@/lib/polling';
import { getTodayBoard, overrideBooking } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { BookingOverrideInput } from '@/lib/api/types';

/**
 * Today board for every sport (filtered by sport chip on the client so switching is instant).
 * Polls every 15 s (`POLL_STAFF_LIVE_MS`, paused in background tabs and while offline); rosters are
 * read from the same data, so they stay in step.
 */
export function useTodayBoard() {
  const refetchInterval = usePollWhileOnline(POLL_STAFF_LIVE_MS);
  return useQuery({
    queryKey: queryKeys.admin.today(),
    queryFn: ({ signal }) => getTodayBoard({}, { signal }),
    refetchInterval,
    staleTime: 5_000,
  });
}

/**
 * The server's "now": `server_time` of the last response plus the time elapsed since it arrived,
 * so a stale device clock never decides which game is on now. Re-renders every `tickMs`.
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

/** Staff cancel with a reason. Refreshes the board, rosters, Home numbers and history. */
export function useOverrideBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, ...input }: OverrideVariables) => overrideBooking(bookingId, input),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.historyAll }),
      ]),
  });
}
