import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { POLL_STAFF_LIVE_MS } from '@/lib/constants';
import { getTodayBoard, overrideBooking } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { BookingOverrideInput } from '@/lib/api/types';

/**
 * Today board for every sport (filtered by sport chip on the client so switching is instant).
 * Polls every 10 s (ADR-007); rosters are read from the same data, so they stay in step.
 */
export function useTodayBoard() {
  return useQuery({
    queryKey: queryKeys.admin.today(),
    queryFn: ({ signal }) => getTodayBoard({}, { signal }),
    refetchInterval: POLL_STAFF_LIVE_MS,
    staleTime: 5_000,
  });
}

export type OverrideVariables = BookingOverrideInput & { bookingId: string };

/** NO_SHOW / UNDO_NO_SHOW / CANCEL. Refreshes the board, rosters, Home numbers and history. */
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
