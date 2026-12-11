import { CalendarDays, Check, MapPin } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Input, Radio, RadioGroup, useToast } from '@/components/ui';
import { formatDate, hhmmToMinutes } from '@/lib/time';
import {
  blockErrorText,
  conflictButtonLabel,
  courtsLabel,
  longShortDate,
  previewRefuses,
  targetsFor,
  weekdaysPhrase,
  type BlockGroup,
  type BlockRules,
} from './blockModel';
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
 * preview (`PATCH … confirm: false`, nothing saved); "Save" sends `confirm: true`.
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
  const reasonError = reason.trim() ? undefined : 'Write the reason students will see.';
  const { ids, scope } = targetsFor(group, choice);
  const liveTarget = timesError
    ? null
    : { ids, scope, input: { start_time: start, end_time: end, reason: reason.trim() } };
  const target = useDebouncedValue(liveTarget);
  const preview = useBlockUpdatePreview(target);
  const count = preview.data?.affected_bookings_count ?? 0;
  const refused = previewRefuses(preview.data);
  const unchanged = start === group.start && end === group.end && reason.trim() === group.reason;

  function save() {
    if (timesError || reasonError || unchanged) return;
    update.mutate(
      { ids, scope, input: { start_time: start, end_time: end, reason: reason.trim() } },
      {
        onSuccess: () => {
          toast.show({
            tone: 'success',
            icon: Check,
            message:
              count > 0
                ? `Block changed. ${count} ${count === 1 ? 'booking was' : 'bookings were'} cancelled and the students emailed.`
                : 'Block changed.',
          });
          onClose();
        },
      },
    );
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
      <dl className="flex flex-col gap-2 rounded-xl bg-offwhite p-4 text-[0.9375rem]">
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
            onChange={() => setChoice('all')}
          />
          <Radio
            name="edit-scope"
            label={`Only ${formatDate(group.dates[0])}`}
            checked={choice === 'day'}
            onChange={() => setChoice('day')}
          />
        </RadioGroup>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Starts"
          type="time"
          value={start}
          step={rules.granularity * 60}
          onChange={(e) => setStart(e.target.value)}
          required
        />
        <Input
          label="Ends"
          type="time"
          value={end}
          step={rules.granularity * 60}
          onChange={(e) => setEnd(e.target.value)}
          required
        />
      </div>
      {timesError && <p className="-mt-2 font-semibold text-danger">{timesError}</p>}

      <Input
        label="Reason students will see"
        value={reason}
        maxLength={120}
        onChange={(e) => setReason(e.target.value)}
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

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={count > 0 && !refused ? 'danger' : 'primary'}
          leadingIcon={Check}
          loading={update.isPending}
          aria-disabled={unchanged || preview.isFetching || undefined}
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
