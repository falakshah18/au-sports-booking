import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Radio, RadioGroup, Sheet, useToast } from '@/components/ui';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  blockErrorText,
  compactHhmmRange,
  courtsLabel,
  removalTargetsFor,
  scopeOptions,
  type BlockGroup,
  type ScopeChoice,
} from './blockModel';
import { PartialRemovalError, useDeleteBlocks, type BlockRemoval } from './queries';

/** "Remove block?" — one day or the whole series. Cancelled bookings stay cancelled. */
export function RemoveBlockSheet({ group, onClose }: { group: BlockGroup; onClose: () => void }) {
  const toast = useToast();
  const [choice, setChoice] = useState<ScopeChoice>('day');
  const options = scopeOptions(group);
  const remove = useDeleteBlocks();
  const flight = useSingleFlight(remove.isPending);
  // The days the API removes for the choice ("The whole series": its other cards' days too).
  const days = options.find((o) => o.value === choice)?.days ?? group.dates.length;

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
        {options.length > 0 && (
          <RadioGroup legend="Which days?">
            {options.map((option) => (
              <Radio
                key={option.value}
                name="remove-scope"
                label={option.label}
                checked={choice === option.value}
                onChange={() => setChoice(option.value)}
              />
            ))}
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
