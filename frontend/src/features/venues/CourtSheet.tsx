import { Check, LandPlot, Plus } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Input, Select, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { Sport, Venue } from '@/lib/api/types';
import { cleanName, nameProblem } from '@/lib/text';
import { useCreateVenue, useUpdateVenues } from './queries';

export type CourtSheetMode = { kind: 'add'; sportId?: number } | { kind: 'edit'; venue: Venue };

/** Longest court name, in characters (backend `VENUE_NAME_MAX_LENGTH`). */
const COURT_NAME_MAX = 60;

/**
 * "Add new court" (R2: sport and name) or rename one. Every court is a whole court for now
 * (decision #61, G30): a new court is created without a capacity, so it gets 1 (#152). The name is
 * checked like the API checks it (plain text, 1–60 characters, an emoji counting once) before
 * anything is sent; a name another court of the sport has (in any case or spacing) comes back as
 * the API's sentence under the field.
 */
export function CourtSheet({
  mode,
  sports,
  onClose,
}: {
  mode: CourtSheetMode;
  sports: Sport[];
  onClose: () => void;
}) {
  const toast = useToast();
  const editing = mode.kind === 'edit' ? mode.venue : null;
  const [sportId, setSportId] = useState<string>(
    String(
      editing?.sport_id ?? (mode.kind === 'add' ? mode.sportId : undefined) ?? sports[0]?.id ?? '',
    ),
  );
  const [name, setName] = useState(editing?.name ?? '');
  const [tried, setTried] = useState(false);
  const create = useCreateVenue();
  const update = useUpdateVenues();
  const error = create.error ?? update.error;
  const duplicate = isApiError(error, 'DUPLICATE_RESOURCE');
  const problem = nameProblem(name, COURT_NAME_MAX, 'court');
  const nameError = tried && problem ? problem : duplicate && error ? error.message : undefined;
  const sportName = sports.find((s) => String(s.id) === sportId)?.name ?? '';
  const pending = create.isPending || update.isPending;

  function save() {
    setTried(true);
    // A second Enter or click while saving would send the court twice.
    if (problem || !sportId || pending) return;
    const clean = cleanName(name);
    if (editing) {
      update.mutate([{ id: editing.id, input: { name: clean } }], {
        onSuccess: () => {
          toast.show({
            tone: 'success',
            icon: Check,
            message: `${sportName} ${clean} saved.`,
          });
          onClose();
        },
      });
    } else {
      create.mutate(
        { sport_id: Number(sportId), name: clean, is_active: true },
        {
          onSuccess: () => {
            toast.show({
              tone: 'success',
              icon: Check,
              message: `${sportName} ${clean} added. Students can book it now.`,
            });
            onClose();
          },
        },
      );
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={editing ? `Edit ${sportName} ${editing.name}` : 'Add new court'}
      footer={
        <>
          <Button leadingIcon={editing ? Check : Plus} loading={pending} onClick={save}>
            {editing ? 'Save court' : 'Add court'}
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
        {!editing && (
          <Select
            label="Sport"
            value={sportId}
            onChange={(e) => {
              create.reset();
              setSportId(e.target.value);
            }}
            // A court can't be added under a closed sport (409 SPORT_INACTIVE).
            options={sports.map((s) => ({
              value: String(s.id),
              label: s.is_active ? s.name : `${s.name} (closed)`,
            }))}
          />
        )}
        <Input
          label="Court name"
          value={name}
          placeholder="For example: Court 5 or Table 3"
          onChange={(e) => {
            create.reset();
            update.reset();
            setName(e.target.value);
          }}
          error={nameError}
          required
        />
        {!editing && (
          <p className="flex items-center gap-2 text-[0.9375rem] text-slate">
            <LandPlot aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />
            Whole court: one booking takes the whole court.
          </p>
        )}
        {error && !duplicate ? <Banner tone="danger" text={getErrorMessage(error)} /> : null}
      </form>
    </Sheet>
  );
}
