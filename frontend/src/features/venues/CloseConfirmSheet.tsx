import { Archive, Ban } from 'lucide-react';
import { useId, useState } from 'react';
import { Banner, Button, Sheet, Spinner, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { DeactivationPreview } from '@/lib/api/types';
import { formatDate, formatTimeRange } from '@/lib/time';
import { useAdminSports, useClosePreview, useUpdateSport, useUpdateVenues } from './queries';

export type CloseTarget =
  | { kind: 'court'; id: number; name: string }
  | { kind: 'sport'; id: number; name: string; courts: number };

const bookingsWord = (n: number) => `${n} ${n === 1 ? 'booking' : 'bookings'}`;
const studentsWord = (n: number) => `${n} ${n === 1 ? 'student' : 'students'}`;

/**
 * The warning popup before retiring a court ("Permanently retire court", H23) or closing a sport.
 * Both cancel every booking on it that has not ended (a game in progress too) and email those
 * students, so the popup is filled from `PATCH …?preview=true`: how many bookings and students,
 * and who. A retired court never opens again from this page; a closed sport can be opened again.
 *
 * Confirming first asks again for the preview and the courts: if bookings came in (or went) since
 * the popup opened, it shows the new numbers and waits for a second confirm; if another Super
 * admin already retired the court (or closed the sport), it says so and saves nothing. The toast
 * then names the students the save really emailed.
 */
export function CloseConfirmSheet({
  target,
  onClose,
}: {
  target: CloseTarget;
  onClose: () => void;
}) {
  const toast = useToast();
  const listId = useId();
  const sports = useAdminSports();
  const preview = useClosePreview({ kind: target.kind, id: target.id });
  const updateVenues = useUpdateVenues();
  const updateSport = useUpdateSport();
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState(false);
  const [alreadyClosed, setAlreadyClosed] = useState(false);
  const saving = checking || updateVenues.isPending || updateSport.isPending;
  const saveError = updateVenues.error ?? updateSport.error;
  const court = target.kind === 'court';
  const data = preview.data;
  const count = data?.affected_bookings_count;

  /** Is the court still open (or the sport) in the latest list? Undefined when it isn't listed. */
  function stillOpen(list: typeof sports.data): boolean | undefined {
    if (!list) return undefined;
    if (!court) return list.find((s) => s.id === target.id)?.is_active;
    return list.flatMap((s) => s.venues).find((v) => v.id === target.id)?.is_active;
  }

  async function confirm() {
    if (saving || alreadyClosed) return;
    const shown = count;
    setChecking(true);
    const [fresh, latest] = await Promise.all([preview.refetch(), sports.refetch()]);
    setChecking(false);
    if (fresh.isError || !fresh.data) return;
    if (stillOpen(latest.data) === false) {
      setAlreadyClosed(true);
      return;
    }
    if (fresh.data.affected_bookings_count !== shown) {
      setChanged(true);
      return;
    }
    setChanged(false);
    const students = fresh.data.affected_students_count;
    const done = () => {
      toast.show({
        tone: 'success',
        message:
          students > 0
            ? `${court ? 'Court retired' : 'Sport closed'}. ${studentsWord(students)} will get an email.`
            : `${court ? 'Court retired' : 'Sport closed'}.`,
      });
      onClose();
    };
    if (court) {
      updateVenues.mutate([{ id: target.id, input: { is_active: false } }], { onSuccess: done });
    } else {
      updateSport.mutate({ id: target.id, input: { is_active: false } }, { onSuccess: done });
    }
  }

  const title = court ? `Permanently retire ${target.name}?` : `Close ${target.name}?`;
  // R2/H23: the court button is always "Permanently retire court"; the warning says how many
  // bookings it cancels.
  const confirmLabel = court
    ? 'Permanently retire court'
    : count
      ? `Close sport & cancel ${bookingsWord(count)}`
      : 'Close sport';

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title={title}
      footer={
        <>
          {!alreadyClosed && (
            <Button
              variant={court || (count ?? 0) > 0 ? 'danger' : 'primary'}
              leadingIcon={court ? Archive : Ban}
              loading={saving}
              disabled={preview.isPending || preview.isError}
              onClick={() => void confirm()}
            >
              {confirmLabel}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {alreadyClosed ? 'Close' : court ? 'Keep the court' : 'Keep it open'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {alreadyClosed ? (
          <Banner
            tone="info"
            text={court ? 'This court has already been retired.' : 'This sport is already closed.'}
          />
        ) : (
          <>
            {court && (
              <Banner
                tone="danger"
                title="This can't be undone"
                text={`Students can't book ${target.name} again, and this page has no way to reopen it. To close it for a few hours or days (a repair), block it on Block courts instead.`}
              />
            )}
            {changed && (
              <Banner
                tone="warn"
                text={`The bookings on this ${court ? 'court' : 'sport'} changed while this was open. Check the new numbers, then confirm again.`}
              />
            )}
            {preview.isPending ? (
              <p className="flex items-center gap-2 text-slate">
                <Spinner size={20} label={null} />
                <span role="status">Checking bookings…</span>
              </p>
            ) : preview.isError ? (
              <Banner tone="danger" text={getErrorMessage(preview.error)} />
            ) : data ? (
              <Impact target={target} preview={data} listId={listId} />
            ) : null}
            {!court && (
              <p className="text-ink">
                Students won&apos;t see any of its {target.courts}{' '}
                {target.courts === 1 ? 'court' : 'courts'} until you open it again. To close it for
                a few hours only, use Block courts instead.
              </p>
            )}
          </>
        )}
        {saveError ? <Banner tone="danger" text={getErrorMessage(saveError)} /> : null}
      </div>
    </Sheet>
  );
}

/** What saving cancels: the counts, then each booking (student, court, day and time). */
function Impact({
  target,
  preview,
  listId,
}: {
  target: CloseTarget;
  preview: DeactivationPreview;
  listId: string;
}) {
  const bookings = preview.affected_bookings_count;
  const students = preview.affected_students_count;
  const court = target.kind === 'court';
  if (bookings === 0) {
    return (
      <Banner
        tone="info"
        text={`No one has booked ${target.name} from now on, so no bookings are cancelled.`}
      />
    );
  }
  const verb = court ? 'Retiring' : 'Closing';
  const where = court ? '' : ' on its courts';
  const emailed = students === 1 ? 'emails that student' : `emails those ${studentsWord(students)}`;
  return (
    <div className="flex flex-col gap-2">
      <Banner
        tone="warn"
        text={`${verb} ${target.name} cancels ${bookingsWord(bookings)}${where} (including any game still on) and ${emailed}.`}
      />
      <p id={listId} className="font-semibold text-ink">
        Bookings that will be cancelled
      </p>
      <ul
        aria-labelledby={listId}
        className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-line p-3 text-[0.9375rem]"
      >
        {preview.bookings.map((b) => (
          <li key={b.booking_id} className="flex flex-wrap gap-x-2">
            <span className="font-semibold text-ink [overflow-wrap:anywhere]">
              {b.student_name}
            </span>
            <span className="text-slate">
              {court ? '' : `${b.venue_name} · `}
              {formatDate(b.start_time)}, {formatTimeRange(b.start_time, b.end_time)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
