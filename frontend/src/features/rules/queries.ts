import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAdminTerms, publishAdminTerms } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';

export function useAdminTerms() {
  return useQuery({
    queryKey: queryKeys.admin.terms,
    queryFn: ({ signal }) => getAdminTerms({ signal }),
    staleTime: 60_000,
  });
}

/** Publishing a new version also changes what students read (`/terms`) and the Activity log. */
export function usePublishTerms() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rules, basedOn }: { rules: string[]; basedOn: string }) =>
      publishAdminTerms(rules, basedOn),
    onSuccess: ({ terms }) => {
      queryClient.setQueryData(queryKeys.admin.terms, terms);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.terms }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
      ]);
    },
  });
}
