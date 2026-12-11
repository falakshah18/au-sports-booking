import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { addStaff, listStaff, removeStaff, updateStaffRole } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { AddStaffInput, StaffRole } from '@/lib/api/types';

export function useStaff(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.admin.staff,
    queryFn: ({ signal }) => listStaff({ signal }),
    staleTime: 30_000,
    enabled: options.enabled ?? true,
  });
}

function invalidate(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.staff }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
  ]);
}

export function useAddStaff() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddStaffInput) => addStaff(input),
    onSuccess: () => invalidate(queryClient),
  });
}

export function useUpdateStaffRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: StaffRole }) => updateStaffRole(id, { role }),
    onSuccess: () => invalidate(queryClient),
  });
}

export function useRemoveStaff() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => removeStaff(id),
    onSuccess: () => invalidate(queryClient),
  });
}
