import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Radio, RadioGroup, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { formatDate } from '@/lib/time';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockErrorText,
  compactHhmmRange,
  courtsLabel,
  targetsFor,
  type BlockGroup,
} from './blockModel';
import { useDeleteBlocks } from './queries';

/** "Remove block?" — one day or the whole series. Cancelled bookings stay cancelled. */
export function RemoveBlockSheet({ group, onClose }: { group: BlockGroup; onClose: () => void }) {
  const toast = useToast();
  const [choice, setChoice] = useState<'day' | 'all'>('day');
  const remove = useDeleteBlocks();
  const flight = useSingleFlight(remove.isPending);
  const days = choice === 'all' || !group.isSeries ? group.dates.length : 1;

  function done() {
    toast.show({
      tone: 'success',
      message: 'Block removed. Students can book these times again.',
    });
    onClose();
  }

  function confirm() {
    // One request however fast the taps (raters, 22 Dec 2026: a double tap sent two deletes).
    flight.run((release) =>
      remove.mutate(targetsFor(group, choice), {
        onSettled: release,
        onSuccess: done,
        // Already gone (another device, or someone else removed it): the outcome is the same.
        onError: (error) => {
          if (isApiError(error, 'NOT_FOUND')) done();
        },
      }),
    );
  }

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
              label={`Every day in this series (${group.dates.length} days)`}
              checked={choice === 'all'}
              onChange={() => setChoice('all')}
            />
          </RadioGroup>
        )}
        <p className="text-ink">
          Students will be able to book these times again. Bookings that this block already
          cancelled stay cancelled.
        </p>
        {remove.error && !isApiError(remove.error, 'NOT_FOUND') ? (
          <Banner tone="danger" text={blockErrorText(remove.error)} />
        ) : null}
      </div>
    </Sheet>
  );
}
