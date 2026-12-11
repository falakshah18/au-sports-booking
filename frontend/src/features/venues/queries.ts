import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createSport,
  createVenue,
  listAdminSports,
  previewSportDeactivation,
  previewVenueDeactivation,
  updateSport,
  updateVenue,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { SportInput, VenueInput } from '@/lib/api/types';

export function useAdminSports() {
  return useQuery({
    queryKey: queryKeys.admin.sports,
    queryFn: ({ signal }) => listAdminSports({ signal }),
    staleTime: 30_000,
  });
}

/** What closing a court / sport would cancel (`PATCH …?preview=true`, nothing saved). */
export function useClosePreview(target: { kind: 'court' | 'sport'; id: number } | null) {
  return useQuery({
    queryKey: [...queryKeys.admin.sports, 'close-preview', target?.kind, target?.id] as const,
    queryFn: () =>
      target!.kind === 'court'
        ? previewVenueDeactivation(target!.id)
        : previewSportDeactivation(target!.id),
    enabled: target !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Courts change the slot grids, Today, Home, history (auto-cancels) and the activity log. */
function invalidateAfterCourtChange(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.sports }),
    queryClient.invalidateQueries({ queryKey: queryKeys.sports }),
    queryClient.invalidateQueries({ queryKey: queryKeys.slots.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.historyAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
  ]);
}

export function useCreateSport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SportInput) => createSport(input),
    onSuccess: () => invalidateAfterCourtChange(queryClient),
  });
}

export function useUpdateSport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<SportInput> }) =>
      updateSport(id, input),
    onSuccess: () => invalidateAfterCourtChange(queryClient),
  });
}

export function useCreateVenue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: VenueInput) => createVenue(input),
    onSuccess: () => invalidateAfterCourtChange(queryClient),
  });
}

/** One or more court updates in a row (the save bar saves every changed court). */
export function useUpdateVenues() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (changes: Array<{ id: number; input: Partial<VenueInput> }>) => {
      const results = [];
      for (const { id, input } of changes) results.push(await updateVenue(id, input));
      return results;
    },
    onSettled: () => invalidateAfterCourtChange(queryClient),
  });
}
