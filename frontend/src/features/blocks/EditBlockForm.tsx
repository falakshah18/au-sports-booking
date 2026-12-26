import { CalendarDays, Check, MapPin } from 'lucide-react';
import { useRef, useState, type MutableRefObject } from 'react';
import { Banner, Button, Input, Radio, RadioGroup, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { formatDate, hhmmToMinutes } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockErrorText,
  blockReasonError,
  checkCanRetry,
  conflictButtonLabel,
  courtsLabel,
  defaultEditChoice,
  editChanges,
  longShortDate,
  previewRefuses,
  reasonCounter,
  scopeOptions,
  targetsFor,
  weekdaysPhrase,
  type BlockGroup,
  type BlockRules,
  type ScopeChoice,
} from './blockModel';
import { PANEL_ACTIONS } from './BlockPanel';
import { ClashSummary } from './ClashSummary';
import { useCheckAgainOnEdit, useDebouncedValue } from './hooks';
import { PartialUpdateError, useBlockUpdatePreview, useUpdateBlocks } from './queries';

export interface EditBlockFormProps {
  group: BlockGroup;
  rules: BlockRules;
  venueName: (venueId: number) => string;
  onClose: () => void;
  /** True while the save is in flight so the parent panel won't close mid-request. */
  savingRef?: MutableRefObject<boolean>;
}

/**
 * Change a block's time or reason — one day or the whole series. The clash check is the edit
 * preview (`PATCH … confirm: false`, nothing saved, times only: the reason never changes who is
 * affected); "Save" sends `confirm: true` with only the fields that changed, so the API keeps each
 * row's own value for the others (a day moved on its own stays where it is).
 */
const listOf = (names: string[]) =>
  new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(names);

/**
 * What an edit that failed part way did, court by court (review of #354, round 3, staff-r2-3).
 * The API saves each court on its own, so the courts before the failure are changed (their
 * bookings cancelled and the students emailed); the courts after it were never sent. The court
 * that failed is unchanged when the API answered; with no answer (connection lost, a gateway
 * timeout) it may have been saved, and the text says that instead of guessing.
 */
function partialEditText(error: PartialUpdateError, group: BlockGroup): string {
  // A card of several days (days moved on their own, sent one by one): each court with its day.
  const name = (id: string) => {
    const row = group.rows.find((r) => r.id === id);
    if (!row) return 'one court';
    return group.dates.length > 1
      ? `${row.venue_name} (${formatDate(row.block_date)})`
      : row.venue_name;
  };
  const saved = error.saved.flatMap((r) => r.block_ids);
  const cancelled = error.saved.reduce((n, r) => n + r.affected_bookings_count, 0);
  const reason = blockErrorText(error.reason);
  const answered =
    isApiError(error.reason) &&
    error.reason.status > 0 &&
    ![502, 504].includes(error.reason.status);
  const parts = [`Changed on ${listOf(saved.map(name))}.`];
  if (cancelled > 0) {
    parts.push(
      `${cancelled} ${cancelled === 1 ? 'booking was' : 'bookings were'} cancelled there and the students emailed.`,
    );
  }
  if (answered) {
    parts.push(`Not changed on ${listOf([error.failedId, ...error.notSent].map(name))}: ${reason}`);
  } else {
    parts.push(`${name(error.failedId)} may not have changed: ${reason}`);
    if (error.notSent.length > 0) parts.push(`Not changed on ${listOf(error.notSent.map(name))}.`);
  }
  return parts.join(' ');
}

export function EditBlockForm({ group, rules, venueName, onClose, savingRef }: EditBlockFormProps) {
  const toast = useToast();
  const [start, setStart] = useState(group.start);
  const [end, setEnd] = useState(group.end);
  const [reason, setReason] = useState(group.reason);
  // The card's own days to start with; the whole of a split series only when picked (round 5).
  const [choice, setChoice] = useState<ScopeChoice>(() => defaultEditChoice(group));
  const options = scopeOptions(group);
  const update = useUpdateBlocks();

  const timesError =
    !start || !end
      ? 'Pick a start and an end time.'
      : hhmmToMinutes(start) >= hhmmToMinutes(end)
        ? 'The end time must be after the start time.'
        : undefined;
  const reasonError = blockReasonError(reason);
  const { ids, scope } = targetsFor(group, choice);
  const changes = editChanges(group, { start, end, reason });
  const { reason: _reason, ...timeChanges } = changes;
  const liveTarget = timesError ? null : { ids, scope, input: timeChanges };
  const target = useDebouncedValue(liveTarget);
  const preview = useBlockUpdatePreview(target);
  // A failed check stays failed while it is checked again on its own (see useNewBlock, round 4).
  const checkLoad = useLoadFailure(preview, JSON.stringify(target));
  const previewError = preview.error ?? checkLoad.error;
  const previewData = previewError ? undefined : preview.data;
  const count = previewData?.affected_bookings_count ?? 0;
  const refused = previewRefuses(previewData);
  const unchanged = Object.keys(changes).length === 0;
  // A failed clash check blocks the save too, as for a new block (useNewBlock): the server refused
  // these times, so saving would only add a second message under the first.
  const previewFailed = Boolean(previewError);
  // The button is re-enabled by the next render, so a second click can arrive before it: this
  // stops the duplicate PATCH without waiting for the state to catch up (and frees itself when the
  // save settles, whatever happened to the per-call callbacks).
  const flight = useSingleFlight(update.isPending);
  // Raters, 22 Dec 2026: while the new times overlapped another block the button read
  // "Overlaps …" and still sent the save (409). A refusal, or a check that has not answered for
  // these exact times yet, keeps it off too.
  const stale = JSON.stringify(liveTarget) !== JSON.stringify(target);
  const checking = liveTarget !== null && (stale || preview.isFetching);
  const blocked = unchanged || checking || refused;
  // A failed check: its Try again, and the next edit asks again, as for a new block (F-02).
  const checkRetry = liveTarget !== null && checkCanRetry(previewError) ? checkLoad : undefined;
  const checkAgainAfterEdit = useCheckAgainOnEdit(
    checkRetry ? previewError : null,
    stale,
    checkLoad.tryAgain,
  );

  // From the tap until the save settles (`update.isPending` only arrives with a later render).
  const localSaving = useRef(false);
  const saving = savingRef ?? localSaving;

  /**
   * A refused save's message is about the values it sent: any change clears it (raters). Never
   * while a save is on its way: a reset then dropped the save's confirmation and closing (and its
   * refusal), and left Save dead.
   */
  function changed<T>(set: (value: T) => void, value: T) {
    if (!saving.current) update.reset();
    checkAgainAfterEdit();
    set(value);
  }

  function save() {
    if (timesError || reasonError || blocked || previewFailed) return;
    flight.run((release) => {
      saving.current = true;
      update.mutate(
        { ids, scope, input: changes },
        {
          onSettled: () => {
            saving.current = false;
            release();
          },
          onSuccess: (results) => {
            // What the save really cancelled (a booking may have come in after the check).
            const cancelled = results.reduce((n, r) => n + r.affected_bookings_count, 0);
            toast.show({
              tone: 'success',
              icon: Check,
              message:
                cancelled > 0
                  ? `Block changed. ${cancelled} ${cancelled === 1 ? 'booking was' : 'bookings were'} cancelled and the students emailed.`
                  : 'Block changed.',
            });
            onClose();
          },
        },
      );
    });
  }

  function close() {
    if (!saving.current) onClose();
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col gap-5"
    >
      <dl className="flex flex-col gap-2 rounded-au bg-paper p-4 text-[0.9375rem]">
        <div className="flex gap-2">
          <dt className="flex items-center gap-2 text-slate">
            <MapPin aria-hidden="true" size={18} strokeWidth={2} />
            <span className="sr-only">Courts</span>
          </dt>
          <dd className="font-semibold text-ink">{courtsLabel(group.courts)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="flex items-center gap-2 text-slate">
            <CalendarDays aria-hidden="true" size={18} strokeWidth={2} />
            <span className="sr-only">Days</span>
          </dt>
          <dd className="font-semibold text-ink">
            {group.isSeries
              ? `Every ${weekdaysPhrase(group.weekdays)} until ${longShortDate(group.until)}`
              : formatDate(group.dates[0])}
          </dd>
        </div>
      </dl>

      {options.length > 0 && (
        <RadioGroup legend="Change which days?">
          {options.map((option) => (
            <Radio
              key={option.value}
              name="edit-scope"
              label={option.label}
              checked={choice === option.value}
              onChange={() => changed(setChoice, option.value)}
            />
          ))}
        </RadioGroup>
      )}

      <div className="grid min-w-0 grid-cols-2 gap-3">
        <Input
          label="Starts"
          type="time"
          value={start}
          step={rules.granularity * 60}
          onChange={(e) => changed(setStart, e.target.value)}
          required
        />
        <Input
          label="Ends"
          type="time"
          value={end}
          step={rules.granularity * 60}
          onChange={(e) => changed(setEnd, e.target.value)}
          required
        />
      </div>
      {timesError && <p className="-mt-2 font-semibold text-danger">{timesError}</p>}

      <Input
        label="Reason students will see"
        value={reason}
        hint={reasonCounter(reason)}
        onChange={(e) => changed(setReason, e.target.value)}
        error={reasonError}
        required
      />

      <ClashSummary
        idle={liveTarget === null}
        preview={previewData}
        loading={preview.isPending && liveTarget !== null}
        error={previewError}
        retry={checkRetry}
        variant="panel"
        venueName={venueName}
      />

      {update.error instanceof PartialUpdateError ? (
        <Banner
          tone="danger"
          title="Only part of the block was changed"
          text={partialEditText(update.error, group)}
        />
      ) : update.error ? (
        <Banner
          tone="danger"
          title="The block wasn't changed"
          text={blockErrorText(update.error)}
        />
      ) : null}

      <div className={PANEL_ACTIONS}>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={count > 0 && !refused ? 'danger' : 'primary'}
          leadingIcon={Check}
          loading={update.isPending}
          // aria-disabled, not disabled: a check that fails after a failed save (offline) turned
          // it off while it had focus, which drops focus to <body> (round 3).
          aria-disabled={blocked || previewFailed || undefined}
        >
          {refused && previewData
            ? conflictButtonLabel(previewData.block_conflicts)
            : count > 0
              ? `Save & cancel ${count} ${count === 1 ? 'booking' : 'bookings'}`
              : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
