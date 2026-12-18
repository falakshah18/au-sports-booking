import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createAdminSport,
  listAdminSports,
  previewAdminSport,
  updateAdminSport,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { AdminSportInput, AdminSportPatch } from '@/lib/api/types';

export function useAdminSports() {
  return useQuery({
    queryKey: queryKeys.admin.sports,
    queryFn: ({ signal }) => listAdminSports({ signal }),
    staleTime: 30_000,
  });
}

/** What the same change would cancel (`PATCH …?preview=true`, nothing saved). */
export function useChangePreview(target: { id: number; patch: AdminSportPatch } | null) {
  return useQuery({
    queryKey: [...queryKeys.admin.sports, 'preview', target?.id, target?.patch] as const,
    queryFn: () => previewAdminSport(target!.id, target!.patch),
    enabled: target !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Courts change the slot grids, Today, Home, history (auto-cancels) and the Activity log. */
function invalidateAfterChange(queryClient: QueryClient) {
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
    mutationFn: (input: AdminSportInput) => createAdminSport(input),
    onSuccess: () => invalidateAfterChange(queryClient),
  });
}

export function useUpdateSport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: AdminSportPatch }) =>
      updateAdminSport(id, patch),
    onSuccess: () => invalidateAfterChange(queryClient),
  });
}
