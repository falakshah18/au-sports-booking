import { CalendarDays, Check, MapPin } from 'lucide-react';
import { useRef, useState } from 'react';
import { Banner, Button, Input, Radio, RadioGroup, useToast } from '@/components/ui';
import { formatDate, hhmmToMinutes } from '@/lib/time';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockErrorText,
  blockReasonError,
  conflictButtonLabel,
  courtsLabel,
  editChanges,
  longShortDate,
  previewRefuses,
  reasonCounter,
  targetsFor,
  weekdaysPhrase,
  type BlockGroup,
  type BlockRules,
} from './blockModel';
import { PANEL_ACTIONS } from './BlockPanel';
import { ClashSummary } from './ClashSummary';
import { useDebouncedValue } from './hooks';
import { useBlockUpdatePreview, useUpdateBlocks } from './queries';

export interface EditBlockFormProps {
  group: BlockGroup;
  rules: BlockRules;
  venueName: (venueId: number) => string;
  onClose: () => void;
}

/**
 * Change a block's time or reason — one day or the whole series. The clash check is the edit
 * preview (`PATCH … confirm: false`, nothing saved, times only: the reason never changes who is
 * affected); "Save" sends `confirm: true` with only the fields that changed, so the API keeps each
 * row's own value for the others (a day moved on its own stays where it is).
 */
export function EditBlockForm({ group, rules, venueName, onClose }: EditBlockFormProps) {
  const toast = useToast();
  const [start, setStart] = useState(group.start);
  const [end, setEnd] = useState(group.end);
  const [reason, setReason] = useState(group.reason);
  const [choice, setChoice] = useState<'day' | 'all'>('all');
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
  const count = preview.data?.affected_bookings_count ?? 0;
  const refused = previewRefuses(preview.data);
  const unchanged = Object.keys(changes).length === 0;
  // A failed clash check blocks the save too, as for a new block (useNewBlock): the server refused
  // these times, so saving would only add a second message under the first.
  const previewFailed = Boolean(preview.error);
  // The button is re-enabled by the next render, so a second click can arrive before it: this
  // stops the duplicate PATCH without waiting for the state to catch up (and frees itself when the
  // save settles, whatever happened to the per-call callbacks).
  const flight = useSingleFlight(update.isPending);
  // Raters, 22 Dec 2026: while the new times overlapped another block the button read
  // "Overlaps …" and still sent the save (409). A refusal, or a check that has not answered for
  // these exact times yet, keeps it off too.
  const checking =
    liveTarget !== null &&
    (JSON.stringify(liveTarget) !== JSON.stringify(target) || preview.isFetching);
  const blocked = unchanged || checking || refused;

  // From the tap until the save settles (`update.isPending` only arrives with a later render).
  const saving = useRef(false);

  /**
   * A refused save's message is about the values it sent: any change clears it (raters). Never
   * while a save is on its way: a reset then dropped the save's confirmation and closing (and its
   * refusal), and left Save dead.
   */
  function changed<T>(set: (value: T) => void, value: T) {
    if (!saving.current) update.reset();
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

      {group.isSeries && (
        <RadioGroup legend="Change which days?">
          <Radio
            name="edit-scope"
            label={`Every day in this series (${group.dates.length} days)`}
            checked={choice === 'all'}
            onChange={() => changed(setChoice, 'all')}
          />
          <Radio
            name="edit-scope"
            label={`Only ${formatDate(group.dates[0])}`}
            checked={choice === 'day'}
            onChange={() => changed(setChoice, 'day')}
          />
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
        preview={preview.data}
        loading={preview.isPending && liveTarget !== null}
        error={preview.error}
        variant="panel"
        venueName={venueName}
      />

      {update.error ? (
        <Banner
          tone="danger"
          title="The block wasn't changed"
          text={blockErrorText(update.error)}
        />
      ) : null}

      <div className={PANEL_ACTIONS}>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={count > 0 && !refused ? 'danger' : 'primary'}
          leadingIcon={Check}
          loading={update.isPending}
          disabled={previewFailed}
          aria-disabled={blocked || undefined}
        >
          {refused && preview.data
            ? conflictButtonLabel(preview.data.block_conflicts)
            : count > 0
              ? `Save & cancel ${count} ${count === 1 ? 'booking' : 'bookings'}`
              : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
