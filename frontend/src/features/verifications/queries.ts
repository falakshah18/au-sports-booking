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
  AdminStudent,
  BulkApproveInput,
  UpdateUserStatusInput,
  UpdateVerificationInput,
  UserListParams,
} from '@/lib/api/types';
import { POLL_STAFF_QUEUE_MS } from '@/lib/constants';
import { pollWhileOnline, useOnline } from '@/lib/polling';
import { FILTERS, paramsFor } from './verificationModel';

function userListOptions(params: UserListParams) {
  return {
    queryKey: queryKeys.admin.users(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listUsers(params, { signal }),
    staleTime: 10_000,
    // The waiting queue refetches every 30 s while online so new students show up without a
    // reload (it is also refetched after every decision, see `useInvalidateUsers`). Every hook
    // that uses these options calls `useOnline()`, so going offline pauses it at once.
    refetchInterval: pollWhileOnline(params.status === 'PENDING' && POLL_STAFF_QUEUE_MS),
  };
}

export function useUserList(params: UserListParams) {
  useOnline();
  return useQuery(userListOptions(params));
}

/**
 * Counts for the filter chips: each chip's `total`, from the first page of its list (the same
 * cache entry the list uses when that chip is open on page 1).
 */
export function useFilterCounts(q: string) {
  useOnline();
  return useQueries({
    queries: FILTERS.map((f) => userListOptions(paramsFor(f.id, q))),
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
    mutationFn: ({
      userId,
      input,
      sent,
    }: {
      userId: string;
      input: UpdateUserStatusInput;
      /**
       * The request already on its way: started inside `pagehide` (with keepalive), where it has
       * to start at once, before the mutation's own steps run (F-03).
       */
      sent?: Promise<AdminStudent>;
    }) => sent ?? updateUserStatus(userId, input),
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
