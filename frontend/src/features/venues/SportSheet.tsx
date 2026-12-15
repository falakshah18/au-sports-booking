import { Check, Plus } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Input, Select, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { Settings, Sport } from '@/lib/api/types';
import { cleanName, nameProblem } from '@/lib/text';
import { useCreateSport, useUpdateSport } from './queries';

/** Longest sport name, in characters (backend `SPORT_NAME_MAX_LENGTH`). */
const SPORT_NAME_MAX = 50;

/**
 * "Add new sport" (R2), or rename one and set its own daily limit / booking length. The name is
 * checked like the API checks it (plain text, 1–50 characters) before anything is sent.
 */
export function SportSheet({
  sport,
  settings,
  onClose,
}: {
  /** Undefined = add a new sport. */
  sport?: Sport;
  settings: Settings | undefined;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(sport?.name ?? '');
  const [quota, setQuota] = useState(String(sport?.daily_quota_override ?? ''));
  const [length, setLength] = useState(String(sport?.slot_duration_override ?? ''));
  const [tried, setTried] = useState(false);
  const create = useCreateSport();
  const update = useUpdateSport();
  const error = create.error ?? update.error;
  const duplicate = isApiError(error, 'DUPLICATE_RESOURCE');
  const problem = nameProblem(name, SPORT_NAME_MAX, 'sport');
  const nameError = tried && problem ? problem : duplicate && error ? error.message : undefined;
  const pending = create.isPending || update.isPending;
  const defaultQuota = settings?.default_daily_quota ?? 1;
  const defaultLength = settings?.slot_duration_mins ?? 60;

  function save() {
    setTried(true);
    if (problem || pending) return;
    const input = {
      name: cleanName(name),
      daily_quota_override: quota ? Number(quota) : null,
      slot_duration_override: length ? Number(length) : null,
    };
    const onSuccess = () => {
      toast.show({
        tone: 'success',
        icon: Check,
        message: sport ? `${input.name} saved.` : `${input.name} added. Now add its courts.`,
      });
      onClose();
    };
    if (sport) update.mutate({ id: sport.id, input }, { onSuccess });
    else create.mutate({ ...input, is_active: true }, { onSuccess });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={sport ? `Edit ${sport.name}` : 'Add new sport'}
      footer={
        <>
          <Button leadingIcon={sport ? Check : Plus} loading={pending} onClick={save}>
            {sport ? 'Save sport' : 'Add sport'}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-5"
      >
        <Input
          label="Sport name"
          value={name}
          placeholder="For example: Squash"
          onChange={(e) => {
            create.reset();
            update.reset();
            setName(e.target.value);
          }}
          error={nameError}
          required
        />
        <Select
          label="Bookings per student per day for this sport"
          value={quota}
          onChange={(e) => setQuota(e.target.value)}
          options={[
            { value: '', label: `Same as Booking rules (${defaultQuota} a day)` },
            ...[1, 2, 3, 4, 5, 6].map((n) => ({
              value: String(n),
              label: `${n} ${n === 1 ? 'time' : 'times'} a day`,
            })),
          ]}
        />
        <Select
          label="Each booking lasts"
          value={length}
          onChange={(e) => setLength(e.target.value)}
          options={[
            { value: '', label: `Same as Booking rules (${defaultLength} minutes)` },
            ...[30, 45, 60, 90, 120].map((n) => ({ value: String(n), label: `${n} minutes` })),
          ]}
          hint="Changes apply to new bookings only."
        />
        {error && !duplicate ? <Banner tone="danger" text={getErrorMessage(error)} /> : null}
      </form>
    </Sheet>
  );
}
