import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { submitOnboarding } from '@/lib/api/endpoints';
import { meQueryOptions } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me, OnboardingInput } from '@/lib/api/types';

/** How often the waiting page re-checks `GET /me` so it moves on by itself once approved. */
export const PENDING_RECHECK_MS = 60_000;

/**
 * `POST /me/onboarding`. On success the session's `me` is replaced with the response (the student
 * is now PENDING), so every guard sees the new stage straight away.
 */
export function useSubmitOnboarding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: OnboardingInput) => submitOnboarding(input),
    onSuccess: async (me: Me | undefined) => {
      // TODO(contract): response body not in api-design.md; we assume the updated `Me` and fall
      // back to re-fetching `GET /me` if the server sends something else.
      if (me && typeof me === 'object' && 'verification_status' in me) {
        queryClient.setQueryData(queryKeys.me, me);
      } else {
        await queryClient.fetchQuery({ ...meQueryOptions(), staleTime: 0 });
      }
    },
  });
}

/** Re-checks `GET /me` on the waiting page (shares the session's cache entry). */
export function useMeRecheck(intervalMs = PENDING_RECHECK_MS) {
  return useQuery({ ...meQueryOptions(), refetchInterval: intervalMs });
}
