import { Ban } from 'lucide-react';
import { Banner, Button, Sheet, Spinner, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { useClosePreview, useUpdateSport, useUpdateVenues } from './queries';

export type CloseTarget =
  | { kind: 'court'; id: number; name: string }
  | { kind: 'sport'; id: number; name: string; courts: number };

function bookingsWord(n: number) {
  return `${n} ${n === 1 ? 'booking' : 'bookings'}`;
}

/**
 * "Close Badminton Court 4?" — closing auto-cancels its future bookings and emails those students
 * (merged contract), so the count comes first, from `PATCH …?preview=true`.
 */
export function CloseConfirmSheet({
  target,
  onClose,
}: {
  target: CloseTarget;
  onClose: () => void;
}) {
  const toast = useToast();
  const preview = useClosePreview({ kind: target.kind, id: target.id });
  const updateVenues = useUpdateVenues();
  const updateSport = useUpdateSport();
  const saving = updateVenues.isPending || updateSport.isPending;
  const saveError = updateVenues.error ?? updateSport.error;
  const count = preview.data?.affected_bookings_count;
  const students = preview.data?.affected_students_count;
  const thing = target.kind === 'court' ? 'court' : 'sport';
  const thingCap = thing === 'court' ? 'Court' : 'Sport';

  function confirm() {
    const done = () => {
      toast.show({
        tone: 'success',
        message:
          students && students > 0
            ? `${thingCap} closed. ${students} ${students === 1 ? 'student' : 'students'} will get an email.`
            : `${thingCap} closed.`,
      });
      onClose();
    };
    if (target.kind === 'court') {
      updateVenues.mutate([{ id: target.id, input: { is_active: false } }], { onSuccess: done });
    } else {
      updateSport.mutate({ id: target.id, input: { is_active: false } }, { onSuccess: done });
    }
  }

  let impact: string;
  if (count === undefined) impact = '';
  else if (count > 0) {
    impact = `Closing ${target.name} cancels ${bookingsWord(count)} (including any game still on) and emails those students that the ${thing} was closed.`;
  } else {
    impact = `No one has booked ${target.name} from now on, so no bookings are cancelled.`;
  }

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title={`Close ${target.name}?`}
      footer={
        <>
          <Button
            variant={count && count > 0 ? 'danger' : 'primary'}
            leadingIcon={Ban}
            loading={saving}
            disabled={preview.isPending}
            onClick={confirm}
          >
            {count && count > 0
              ? `Close ${thing} & cancel ${bookingsWord(count)}`
              : `Close ${thing}`}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Keep it open
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {preview.isPending ? (
          <p className="flex items-center gap-2 text-slate">
            <Spinner size={20} label={null} />
            <span role="status">Checking bookings…</span>
          </p>
        ) : preview.error ? (
          <Banner tone="danger" text={getErrorMessage(preview.error)} />
        ) : (
          <Banner tone={count && count > 0 ? 'warn' : 'info'} text={impact} />
        )}
        <p className="text-ink">
          {target.kind === 'sport'
            ? `Students won't see any of its ${target.courts} ${target.courts === 1 ? 'court' : 'courts'} until you open it again.`
            : "Students won't see this court until you open it again."}{' '}
          To close it for a few hours only, use Block courts instead.
        </p>
        {saveError ? <Banner tone="danger" text={getErrorMessage(saveError)} /> : null}
      </div>
    </Sheet>
  );
}
