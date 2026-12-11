import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/ui';
import {
  blockButtonLabel,
  canPreview,
  initialDraft,
  previewRefuses,
  toBlockInput,
  validateDraft,
  type BlockDraft,
  type BlockRules,
} from './blockModel';
import { useDebouncedValue } from './hooks';
import { useBlockPreview, useCreateBlock } from './queries';

/** Draft, clash check and save for a new block — shared by the desktop panel and the wizard. */
export function useNewBlock(rules: BlockRules, onDone: () => void) {
  const toast = useToast();
  const [draft, setDraft] = useState<BlockDraft>(() => initialDraft(rules));
  const errors = validateDraft(draft, rules);
  const previewable = canPreview(errors);
  const liveInput = previewable ? toBlockInput(draft) : null;
  const debouncedInput = useDebouncedValue(liveInput);
  const preview = useBlockPreview(debouncedInput);
  const create = useCreateBlock();

  const stale =
    JSON.stringify({ ...liveInput, reason: '' }) !==
    JSON.stringify({ ...debouncedInput, reason: '' });
  const checking = previewable && (stale || preview.isFetching || preview.isPlaceholderData);
  const previewData = previewable && !preview.isError ? preview.data : undefined;

  function update(patch: Partial<BlockDraft>) {
    create.reset();
    setDraft((current) => ({ ...current, ...patch }));
  }

  /** Returns false (and leaves errors to show) when the draft isn't complete. */
  function submit(): boolean {
    if (Object.keys(errors).length > 0 || checking) return false;
    const input = toBlockInput(draft);
    create.mutate(input, {
      onSuccess: () => {
        const count = previewData?.affected_students_count ?? 0;
        const courts = input.venue_ids.length > 1 ? 'Courts blocked' : 'Court blocked';
        toast.show({
          tone: 'success',
          icon: CircleCheck,
          message:
            count > 0
              ? `${courts}. ${count} ${count === 1 ? 'student gets' : 'students get'} an email with your reason.`
              : `${courts}. No bookings were affected.`,
        });
        onDone();
      },
    });
    return true;
  }

  return {
    draft,
    update,
    errors,
    previewable,
    preview: previewData,
    previewError: previewable ? preview.error : null,
    previewLoading: previewable && !previewData && !preview.isError,
    checking,
    buttonLabel: blockButtonLabel(previewData, draft.venueIds.length),
    affectedCount: previewData?.affected_bookings_count ?? 0,
    /** The clash check says this block would be refused (overlaps another block). */
    refused: previewRefuses(previewData),
    submit,
    saving: create.isPending,
    saveError: create.error,
  };
}
