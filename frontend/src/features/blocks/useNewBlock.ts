import { CircleCheck } from 'lucide-react';
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useToast } from '@/components/ui';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockButtonLabel,
  canPreview,
  checkCanRetry,
  initialDraft,
  previewRefuses,
  toBlockInput,
  toPreviewInput,
  validateDraft,
  type BlockDraft,
  type BlockRules,
} from './blockModel';
import { serverNowIso, useCheckAgainOnEdit, useDebouncedValue, type ServerClock } from './hooks';
import { useBlockPreview, useCreateBlock } from './queries';

/**
 * Where the page keeps the draft, so turning the screen (the desktop panel and the phone wizard
 * swap at 1024 px) keeps what was typed (raters, 22 Dec 2026). `null` = start a new one.
 */
export interface NewBlockDraftStore {
  draft: BlockDraft | null;
  setDraft: Dispatch<SetStateAction<BlockDraft | null>>;
}

/** Draft, clash check and save for a new block — shared by the desktop panel and the wizard. */
export function useNewBlock(
  rules: BlockRules & Partial<ServerClock>,
  onDone: () => void,
  store?: NewBlockDraftStore,
) {
  const toast = useToast();
  // The server's time now (its last answer plus the time since), else this device's clock.
  const [fresh] = useState<BlockDraft>(() =>
    initialDraft(
      rules,
      serverNowIso(rules.serverTime, rules.serverTimeReceivedAt ?? 0) ?? new Date().toISOString(),
    ),
  );
  const [own, setOwn] = useState<BlockDraft>(fresh);
  const draft = store ? (store.draft ?? fresh) : own;
  const errors = validateDraft(draft, rules);
  const previewable = canPreview(errors);
  const liveInput = previewable ? toPreviewInput(draft) : null;
  const debouncedInput = useDebouncedValue(liveInput);
  const preview = useBlockPreview(debouncedInput);
  const create = useCreateBlock();
  const flight = useSingleFlight(create.isPending);
  // From the tap until the save settles: `isPending` only arrives with a later render, so a
  // reset() while the request is in flight would drop its toast/close/error (see Edit block).
  const saving = useRef(false);

  const stale = JSON.stringify(liveInput) !== JSON.stringify(debouncedInput);
  const checking = previewable && (stale || preview.isFetching || preview.isPlaceholderData);
  // A failed check stays failed while TanStack checks the same times again on its own (back
  // online, back to the tab): the previous times' check (keepPreviousData) showed instead, then the
  // failure again (round 4). A failed refresh of a check that worked still shows its error.
  const checkLoad = useLoadFailure(preview, JSON.stringify(debouncedInput));
  const previewError = previewable ? (preview.error ?? checkLoad.error) : null;
  const previewData = previewable && !previewError ? preview.data : undefined;
  // A check that failed on the server's side or with no answer can be asked again: its Try again,
  // and the next edit (the reason is not part of the check, so typing it asked nothing; F-02).
  const checkRetry = checkCanRetry(previewError) ? checkLoad : undefined;
  const checkAgainAfterEdit = useCheckAgainOnEdit(
    checkRetry ? previewError : null,
    stale,
    checkLoad.tryAgain,
  );

  // The clash check says another block is there: saving is off until the time is changed, as
  // for Edit block (pages.md; it was sent and refused with 409, round 3b).
  const refused = previewRefuses(previewData);
  // A failed clash check blocks the save too: the server refused these times (a past block, say),
  // so saving would only add a second message under the first.
  const canSubmit =
    Object.keys(errors).length === 0 && !checking && !create.isPending && !previewError && !refused;

  function update(patch: Partial<BlockDraft>) {
    if (!saving.current) create.reset();
    checkAgainAfterEdit();
    if (store) store.setDraft((current) => ({ ...(current ?? fresh), ...patch }));
    else setOwn((current) => ({ ...current, ...patch }));
  }

  /** Returns false (and leaves the message to show) when the block can't be saved yet. */
  function submit(): boolean {
    if (!canSubmit) return false;
    const input = toBlockInput(draft);
    flight.run((release) => {
      saving.current = true;
      create.mutate(input, {
        onSuccess: (created) => {
          // What the save really cancelled (someone may have booked after the clash check).
          const count = created.affected_students_count;
          const courts = input.venue_ids.length > 1 ? 'Courts blocked' : 'Court blocked';
          toast.show({
            tone: 'success',
            icon: CircleCheck,
            message:
              count > 0
                ? `${courts}. ${count} ${count === 1 ? 'student' : 'students'} will get an email.`
                : `${courts}. No bookings were affected.`,
          });
          onDone();
        },
        onSettled: () => {
          saving.current = false;
          release();
        },
      });
    });
    return true;
  }

  return {
    draft,
    update,
    errors,
    previewable,
    preview: previewData,
    previewError,
    /** Try again for a failed check (none when asking again would get the same refusal). */
    checkRetry,
    previewLoading: previewable && !previewData && !preview.isError,
    checking,
    buttonLabel: blockButtonLabel(previewData, draft.venueIds.length),
    affectedCount: previewData?.affected_bookings_count ?? 0,
    /** The clash check says this block would be refused (overlaps another block). */
    refused,
    submit,
    saving: create.isPending,
    saveError: create.error,
  };
}
