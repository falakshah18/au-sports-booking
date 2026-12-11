import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  createBlock,
  deleteBlock,
  listBlocks,
  previewBlock,
  updateBlock,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { BlockInput, BlockListParams, BlockScope, BlockUpdateInput } from '@/lib/api/types';

export function useBlocks(params: BlockListParams, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.admin.blocks(params),
    queryFn: ({ signal }) => listBlocks(params, { signal }),
    staleTime: 15_000,
    enabled: options.enabled ?? true,
  });
}

/**
 * Clash check (`POST /admin/blocks/preview`). `input` null = the form isn't complete yet.
 * The reason is left out of the key: it never changes who is affected.
 */
export function useBlockPreview(input: BlockInput | null) {
  const { reason: _reason, ...keyPart } = input ?? ({} as Partial<BlockInput>);
  return useQuery({
    queryKey: [...queryKeys.admin.blocksAll, 'preview', keyPart] as const,
    queryFn: () => previewBlock(input!),
    enabled: input !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });
}

/** Everything a block changes: blocks, slot grids, Today, Home, history and the activity log. */
function invalidateAfterBlockChange(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.blocksAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.historyAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.slots.all }),
  ]);
}

export function useCreateBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: BlockInput) => createBlock(input),
    onSuccess: () => invalidateAfterBlockChange(queryClient),
  });
}

/** Edit one or more rows (one call per row when editing "only this day" of a multi-court block). */
export function useUpdateBlocks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      ids,
      input,
      scope,
    }: {
      ids: string[];
      input: BlockUpdateInput;
      scope: BlockScope;
    }) => {
      const results = [];
      for (const id of ids) results.push(...(await updateBlock(id, input, scope)));
      return results;
    },
    onSettled: () => invalidateAfterBlockChange(queryClient),
  });
}

export function useDeleteBlocks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, scope }: { ids: string[]; scope: BlockScope }) => {
      for (const id of ids) await deleteBlock(id, scope);
    },
    onSettled: () => invalidateAfterBlockChange(queryClient),
  });
}
