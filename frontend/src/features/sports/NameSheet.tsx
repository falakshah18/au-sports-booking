import { Check, Plus } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Banner, Button, ErrorSummary, Input, Sheet, Stepper, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminSport } from '@/lib/api/types';
import { useSingleFlight } from '@/lib/useSingleFlight';
import { useCreateSport, useUpdateSport } from './queries';
import {
  cleanSportName,
  courtsWord,
  MAX_COURTS,
  SPORT_NAME_MAX,
  sportNameProblem,
} from './sportsModel';

/**
 * "Add a sport" (a name and how many courts it has, in one go) or, with `sport`, rename one.
 * The name is checked like the API checks it before anything is sent; a name already in use
 * (any case) is the API's `409`, shown on the field. A second tap while saving does nothing.
 */
export function NameSheet({ sport, onClose }: { sport?: AdminSport; onClose: () => void }) {
  const toast = useToast();
  const nameId = useId();
  const [name, setName] = useState(sport?.name ?? '');
  const [courts, setCourts] = useState(4);
  const [tried, setTried] = useState(0);
  const create = useCreateSport();
  const update = useUpdateSport();
  const error = create.error ?? update.error;
  const duplicate = isApiError(error, 'DUPLICATE_RESOURCE');
  const problem = sportNameProblem(name);
  const nameError = tried > 0 && problem ? problem : duplicate && error ? error.message : undefined;
  const pending = create.isPending || update.isPending;
  // One request however fast the taps: `pending` arrives a render after the tap (raters,
  // 22 Dec 2026: a double tap added the sport, then said the name was taken).
  const flight = useSingleFlight(pending);
  // From the tap until the request settles: a reset() while it is in flight would drop its
  // toast/close/error (see Edit block), and `pending` only arrives with a later render.
  const saving = useRef(false);

  function save() {
    if (pending) return;
    if (problem) {
      setTried((n) => n + 1);
      return;
    }
    const clean = cleanSportName(name);
    if (sport) {
      if (clean === sport.name) {
        onClose();
        return;
      }
      flight.run((done) => {
        saving.current = true;
        update.mutate(
          { id: sport.id, patch: { name: clean } },
          {
            onSettled: () => {
              saving.current = false;
              done();
            },
            onSuccess: () => {
              update.reset();
              toast.show({ tone: 'success', icon: Check, message: `Renamed to ${clean}.` });
              onClose();
            },
          },
        );
      });
      return;
    }
    flight.run((done) => {
      saving.current = true;
      create.mutate(
        { name: clean, court_count: courts },
        {
          onSettled: () => {
            saving.current = false;
            done();
          },
          onSuccess: () => {
            create.reset();
            toast.show({
              tone: 'success',
              icon: Check,
              message: `${clean} added with ${courtsWord(courts)}.`,
            });
            onClose();
          },
        },
      );
    });
  }

  function close() {
    if (!saving.current && !pending) onClose();
  }

  return (
    <Sheet
      open
      onClose={close}
      title={sport ? `Rename ${sport.name}` : 'Add a sport'}
      footer={
        <>
          <Button leadingIcon={sport ? Check : Plus} loading={pending} onClick={save}>
            {sport ? 'Save name' : 'Add sport'}
          </Button>
          <Button variant="secondary" disabled={pending} onClick={close}>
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
        <ErrorSummary
          errors={nameError ? [{ id: nameId, message: nameError }] : []}
          focusSignal={tried}
        />
        <Input
          id={nameId}
          label="Sport name"
          value={name}
          placeholder="For example: Squash"
          maxLength={SPORT_NAME_MAX * 2}
          onChange={(e) => {
            if (!saving.current) {
              create.reset();
              update.reset();
            }
            setName(e.target.value);
          }}
          error={nameError}
          required
        />
        {!sport && (
          <div>
            <Stepper
              label="Number of courts"
              value={courts}
              min={1}
              max={MAX_COURTS}
              onChange={setCourts}
              formatValue={(n) => String(n)}
            />
            <p className="mt-2 text-[0.9375rem] text-slate">
              Makes {courts === 1 ? 'Court 1' : `Court 1 to Court ${courts}`}. Each court is booked
              whole by one student. You can change the number later.
            </p>
          </div>
        )}
        {error && !duplicate ? <Banner tone="danger" text={getErrorMessage(error)} /> : null}
      </form>
    </Sheet>
  );
}
