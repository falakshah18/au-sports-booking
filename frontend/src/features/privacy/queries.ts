import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAdminPrivacy, getPrivacy, publishAdminPrivacy } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';

/** The published privacy notice (`GET /privacy`, public). */
export function usePrivacyNotice() {
  return useQuery({
    queryKey: queryKeys.privacy,
    queryFn: ({ signal }) => getPrivacy({ signal }),
    staleTime: 60_000,
    retry: 1,
  });
}

/** Super admins: the notice as the editor sees it. */
export function useAdminPrivacy() {
  return useQuery({
    queryKey: queryKeys.admin.privacy,
    queryFn: ({ signal }) => getAdminPrivacy({ signal }),
    staleTime: 60_000,
  });
}

/** Publishing changes the public page (`/privacy`) and the Activity log. */
export function usePublishPrivacy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, basedOn }: { body: string; basedOn: string }) =>
      publishAdminPrivacy(body, basedOn),
    onSuccess: ({ notice }) => {
      queryClient.setQueryData(queryKeys.admin.privacy, notice);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.privacy }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
      ]);
    },
  });
}
