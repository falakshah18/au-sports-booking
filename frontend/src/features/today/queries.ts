import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { POLL_STAFF_LIVE_MS } from '@/lib/constants';
import { getTodayBoard, overrideBooking } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { BookingOverrideInput, TodayBoard } from '@/lib/api/types';
import { applyOverride, serverNowMs } from './boardModel';

/** The board plus the device time it arrived at, to keep "now" on the server's clock. */
export type TodayBoardView = TodayBoard & { received_at?: number };

/**
 * Today board for every sport (filtered by sport chip on the client so switching is instant).
 * Polls every 10 s (ADR-007) and pauses in a background tab; rosters are read from the same
 * response, so there is no separate roster request.
 */
export function useTodayBoard() {
  return useQuery({
    queryKey: queryKeys.admin.today(),
    queryFn: async ({ signal }): Promise<TodayBoardView> => ({
      ...(await getTodayBoard({}, { signal })),
      received_at: Date.now(),
    }),
    refetchInterval: POLL_STAFF_LIVE_MS,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

/** "Now" on the server's clock (`server_time` + time since the response), re-read every 5 s. */
export function useServerNow(board: TodayBoardView | undefined): number | undefined {
  const [deviceNow, setDeviceNow] = useState(() => Date.now());
  const [seen, setSeen] = useState(board?.received_at);
  // A fresh response restarts the count from its own arrival time (adjusting state while rendering).
  if (board?.received_at !== seen) {
    setSeen(board?.received_at);
    if (board?.received_at !== undefined) setDeviceNow(board.received_at);
  }
  useEffect(() => {
    const id = setInterval(() => setDeviceNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  return board ? serverNowMs(board.server_time, board.received_at, deviceNow) : undefined;
}

export type OverrideVariables = BookingOverrideInput & { bookingId: string };

/**
 * NO_SHOW / UNDO_NO_SHOW / CANCEL. Updates the cached board at once, cancelling in-flight polls so
 * an old answer can't overwrite it, and puts the old board back if the server refuses. Always
 * refetches the board, Home numbers and history afterwards (also covers 404 NOT_FOUND).
 */
export function useOverrideBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, ...input }: OverrideVariables) => overrideBooking(bookingId, input),
    onMutate: async ({ bookingId, action }) => {
      const key = queryKeys.admin.today();
      await queryClient.cancelQueries({ queryKey: queryKeys.admin.bookingsAll });
      await queryClient.cancelQueries({ queryKey: queryKeys.admin.home });
      const previous = queryClient.getQueryData<TodayBoardView>(key);
      if (previous) {
        const nowIso = new Date(
          serverNowMs(previous.server_time, previous.received_at, Date.now()),
        ).toISOString();
        queryClient.setQueryData<TodayBoardView>(key, {
          ...applyOverride(previous, bookingId, action, nowIso),
        });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.admin.today(), context.previous);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.historyAll }),
      ]),
  });
}
