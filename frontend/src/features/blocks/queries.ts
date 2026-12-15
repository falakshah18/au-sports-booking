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
  previewBlockUpdate,
  updateBlock,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type {
  BlockConflict,
  BlockInput,
  BlockListParams,
  BlockScope,
  BlockUpdateInput,
  BlockUpdatePreview,
} from '@/lib/api/types';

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

/**
 * Edit preview (`PATCH /admin/blocks/{id}` with `confirm: false`, read-only) for every row the edit
 * sends (one call per row when editing "only this day" of a multi-court block), merged into one:
 * bookings de-duplicated, `can_update` only if every row can be updated, all overlapping blocks.
 */
export function useBlockUpdatePreview(
  target: { ids: string[]; scope: BlockScope; input: Omit<BlockUpdateInput, 'confirm'> } | null,
) {
  const { reason: _reason, ...keyInput } = target?.input ?? {};
  return useQuery({
    queryKey: [
      ...queryKeys.admin.blocksAll,
      'update-preview',
      target?.ids,
      target?.scope,
      keyInput,
    ] as const,
    queryFn: async (): Promise<BlockUpdatePreview> => {
      const parts = await Promise.all(
        target!.ids.map((id) => previewBlockUpdate(id, target!.input, target!.scope)),
      );
      return mergeUpdatePreviews(parts);
    },
    enabled: target !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });
}

export function mergeUpdatePreviews(parts: BlockUpdatePreview[]): BlockUpdatePreview {
  if (parts.length === 1) return parts[0];
  const bookings = [...new Map(parts.flatMap((p) => p.bookings).map((b) => [b.booking_id, b]))]
    .map(([, b]) => b)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  const conflicts = new Map<string, BlockConflict>();
  for (const c of parts.flatMap((p) => p.block_conflicts)) conflicts.set(c.block_id, c);
  return {
    affected_bookings_count: bookings.length,
    affected_students_count: new Set(bookings.map((b) => b.user_id)).size,
    bookings,
    bookings_truncated: parts.some((p) => p.bookings_truncated),
    dates: [...new Set(parts.flatMap((p) => p.dates))].sort(),
    affected_dates: [...new Set(parts.flatMap((p) => p.affected_dates))].sort(),
    blocks_count: parts.reduce((n, p) => n + p.blocks_count, 0),
    can_update: parts.every((p) => p.can_update),
    block_conflicts: [...conflicts.values()],
  };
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

/**
 * Refreshes after a refusal too (without waiting, so the error shows at once): a
 * `409 SLOT_UNAVAILABLE` means someone else's block now overlaps, so the list shows it ("…or edit
 * that block") and the clash check names it.
 */
export function useCreateBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: BlockInput) => createBlock(input),
    onSuccess: () => invalidateAfterBlockChange(queryClient),
    onError: () => void invalidateAfterBlockChange(queryClient),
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
      input: Omit<BlockUpdateInput, 'confirm'>;
      scope: BlockScope;
    }) => {
      const results = [];
      for (const id of ids) results.push(await updateBlock(id, input, scope));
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
