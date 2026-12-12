import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  bulkApproveUsers,
  deleteIdCardPhotos,
  listUsers,
  updateUserStatus,
  updateUserVerification,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type {
  BulkApproveInput,
  UpdateUserStatusInput,
  UpdateVerificationInput,
  UserListParams,
} from '@/lib/api/types';
import { POLL_STAFF_SUMMARY_MS } from '@/lib/constants';
import { FILTERS, paramsFor } from './verificationModel';

function userListOptions(params: UserListParams) {
  return {
    queryKey: queryKeys.admin.users(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listUsers(params, { signal }),
    staleTime: 10_000,
    // The waiting queue refetches every 30 s so new students show up without a reload
    // (it is also refetched after every decision, see `useInvalidateUsers`).
    refetchInterval: params.status === 'PENDING' ? POLL_STAFF_SUMMARY_MS : undefined,
  };
}

export function useUserList(params: UserListParams) {
  return useQuery(userListOptions(params));
}

/**
 * Counts for the filter chips: one list request per chip (same cache entries the list uses).
 * The API's `total` is the count; there is no counts endpoint, so this is 5 small list requests.
 */
export function useFilterCounts(q: string) {
  const query = q.trim();
  return useQueries({
    queries: FILTERS.map((f) => userListOptions(paramsFor(f.id, query))),
    combine: (results) =>
      Object.fromEntries(FILTERS.map((f, i) => [f.id, results[i].data?.total])) as Record<
        (typeof FILTERS)[number]['id'],
        number | undefined
      >,
  });
}

function useInvalidateUsers() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.admin.usersAll }),
      queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
    ]);
}

export function useUpdateUserStatus() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: ({ userId, input }: { userId: string; input: UpdateUserStatusInput }) =>
      updateUserStatus(userId, input),
    onSettled: invalidate,
  });
}

export function useUpdateVerification() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: ({ userId, input }: { userId: string; input: UpdateVerificationInput }) =>
      updateUserVerification(userId, input),
    onSettled: invalidate,
  });
}

export function useBulkApprove() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (input: BulkApproveInput) => bulkApproveUsers(input),
    onSettled: invalidate,
  });
}

export function useDeleteIdPhotos() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (userId: string) => deleteIdCardPhotos(userId),
    onSettled: invalidate,
  });
}
