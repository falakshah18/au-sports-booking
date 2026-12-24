import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Radio, RadioGroup, Sheet, useToast } from '@/components/ui';
import { formatDate } from '@/lib/time';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockErrorText,
  compactHhmmRange,
  courtsLabel,
  everyDayLabel,
  removalTargetsFor,
  type BlockGroup,
} from './blockModel';
import { PartialRemovalError, useDeleteBlocks, type BlockRemoval } from './queries';

/** "Remove block?" — one day or the whole series. Cancelled bookings stay cancelled. */
export function RemoveBlockSheet({ group, onClose }: { group: BlockGroup; onClose: () => void }) {
  const toast = useToast();
  const [choice, setChoice] = useState<'day' | 'all'>('day');
  const remove = useDeleteBlocks();
  const flight = useSingleFlight(remove.isPending);
  // "Every day" is every day of the series the API removes, days moved on their own included.
  const days = !group.isSeries
    ? group.dates.length
    : choice === 'all'
      ? group.ownsSeries
        ? group.seriesDates.length
        : group.dates.length
      : 1;

  /**
   * Every row is gone once the removal succeeds: rows already removed (another device, someone
   * else) are skipped, not counted as done. Said as it is when this tap removed none of them.
   */
  function done({ deleted }: BlockRemoval) {
    toast.show({
      tone: 'success',
      message:
        deleted > 0
          ? 'Block removed. Students can book these times again.'
          : 'This block was already removed. Students can book these times again.',
    });
    onClose();
  }

  function confirm() {
    // One request however fast the taps (raters, 22 Dec 2026: a double tap sent two deletes).
    flight.run((release) =>
      remove.mutate(removalTargetsFor(group, choice), { onSettled: release, onSuccess: done }),
    );
  }

  const failure = remove.error;
  const failureText =
    failure instanceof PartialRemovalError
      ? `${blockErrorText(failure.reason)} Part of this block is removed, but the rest is still blocked.`
      : failure
        ? blockErrorText(failure)
        : null;

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title="Remove this block?"
      description={`${courtsLabel(group.courts)} · ${compactHhmmRange(group.start, group.end)} · “${group.reason}”`}
      footer={
        <>
          <Button
            variant="danger"
            leadingIcon={Trash2}
            loading={remove.isPending}
            onClick={confirm}
          >
            {days > 1 ? `Remove ${days} days` : 'Remove block'}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Keep it
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {group.isSeries && (
          <RadioGroup legend="Which days?">
            <Radio
              name="remove-scope"
              label={`Only ${formatDate(group.dates[0])}`}
              checked={choice === 'day'}
              onChange={() => setChoice('day')}
            />
            <Radio
              name="remove-scope"
              label={everyDayLabel(group)}
              checked={choice === 'all'}
              onChange={() => setChoice('all')}
            />
          </RadioGroup>
        )}
        <p className="text-ink">
          Students will be able to book these times again. Bookings that this block already
          cancelled stay cancelled.
        </p>
        {failureText ? <Banner tone="danger" text={failureText} /> : null}
      </div>
    </Sheet>
  );
}
