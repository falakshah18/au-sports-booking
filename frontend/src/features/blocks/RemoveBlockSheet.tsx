import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Radio, RadioGroup, Sheet, useToast } from '@/components/ui';
import { formatDate } from '@/lib/time';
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
  const days = choice === 'all' || !group.isSeries ? group.dates.length : 1;

  function confirm() {
    remove.mutate(targetsFor(group, choice), {
      onSuccess: () => {
        toast.show({
          tone: 'success',
          message: 'Block removed. Students can book these times again.',
        });
        onClose();
      },
    });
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
        {remove.error ? <Banner tone="danger" text={blockErrorText(remove.error)} /> : null}
      </div>
    </Sheet>
  );
}
