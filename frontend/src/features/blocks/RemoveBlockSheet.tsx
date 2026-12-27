import { Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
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
  // From the tap until the removal settles: a close while it is in flight would drop the partial
  // removal warning, and `isPending` only arrives with a later render.
  const removing = useRef(false);
  // The days the API removes for the choice ("The whole series": its other cards' days too).
  const days = options.find((o) => o.value === choice)?.days ?? group.dates.length;

  function close() {
    if (removing.current || remove.isPending) return;
    onClose();
  }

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
    flight.run((release) => {
      removing.current = true;
      remove.mutate(removalTargetsFor(group, choice), {
        onSettled: () => {
          removing.current = false;
          release();
        },
        onSuccess: done,
      });
    });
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
      onClose={close}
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
          <Button variant="secondary" disabled={remove.isPending} onClick={close}>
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
