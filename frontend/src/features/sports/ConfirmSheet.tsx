import { Archive, Ban } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { Banner, Button, Sheet, Spinner, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminSport, AdminSportPatch, SportChangePreview } from '@/lib/api/types';
import { formatDate, formatTimeRange } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { useChangePreview, useUpdateSport } from './queries';
import {
  bookingsWord,
  courtsWord,
  PREVIEW_LISTED,
  previewSentence,
  previewSignature,
  sortedCourtNames,
  studentsWord,
} from './sportsModel';

/** What the sheet confirms: a lower number of courts, or closing the whole sport. */
export type ConfirmTarget =
  { kind: 'courts'; sport: AdminSport; to: number } | { kind: 'close'; sport: AdminSport };

/**
 * The warning before retiring courts or closing a sport (decision of 18 Dec 2026). Both cancel the
 * bookings on those courts that have not ended (a game in progress too) and email each student
 * once, so the sheet is filled from `PATCH …?preview=true`: how many bookings and students, which
 * courts, and who. Nothing is saved until the Super admin confirms.
 *
 * Confirming asks for the preview again: if bookings came in (or went) since the sheet opened it
 * shows the new numbers and waits for a second confirm. The button is locked from the first tap
 * until the request settles, so a double tap sends one change.
 */
export function ConfirmSheet({ target, onClose }: { target: ConfirmTarget; onClose: () => void }) {
  const toast = useToast();
  const listId = useId();
  const { sport } = target;
  const closing = target.kind === 'close';
  const patch: AdminSportPatch = closing ? { is_active: false } : { court_count: target.to };
  const preview = useChangePreview({ id: sport.id, patch });
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const previewLoad = useLoadFailure(preview);
  const previewFailed = preview.isError || previewLoad.failed;
  const update = useUpdateSport();
  const sending = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState(false);
  const saving = checking || update.isPending;
  const data = preview.data;
  const retiring = closing ? 0 : sport.court_count - target.to;
  // The names come from the preview (a legacy sport may call them "Table 2"), so the sheet reads
  // generically until it has them.
  const names = data ? sortedCourtNames(data.courts) : [];

  async function confirm() {
    if (sending.current || preview.isPending || previewFailed) return;
    sending.current = true;
    const shown = data ? previewSignature(data) : null;
    setChecking(true);
    const fresh = await preview.refetch();
    setChecking(false);
    if (fresh.isError || !fresh.data) {
      sending.current = false;
      return;
    }
    if (previewSignature(fresh.data) !== shown) {
      setChanged(true);
      sending.current = false;
      return;
    }
    setChanged(false);
    update.mutate(
      { id: sport.id, patch },
      {
        onSuccess: (result) => {
          const students = result.cancelled_students_count;
          const lead = closing
            ? `${sport.name} closed.`
            : `${sport.name} now has ${courtsWord(target.kind === 'courts' ? target.to : 0)}.`;
          toast.show({
            tone: 'success',
            message: students > 0 ? `${lead} ${studentsWord(students)} will get an email.` : lead,
          });
          onClose();
        },
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  }

  function close() {
    if (!sending.current && !update.isPending) onClose();
  }

  const title = closing
    ? `Close ${sport.name}?`
    : `Retire ${courtsWord(retiring)} of ${sport.name}?`;
  const count = data?.affected_bookings_count;
  const confirmLabel = closing
    ? count
      ? `Close sport & cancel ${bookingsWord(count)}`
      : 'Close sport'
    : count
      ? `Retire & cancel ${bookingsWord(count)}`
      : retiring === 1
        ? 'Retire court'
        : 'Retire courts';

  return (
    <Sheet
      open
      onClose={close}
      role="alertdialog"
      title={title}
      footer={
        <>
          <Button
            variant={count ? 'danger' : 'primary'}
            leadingIcon={closing ? Ban : Archive}
            loading={saving}
            // aria-disabled, not disabled: a re-check that fails on confirm turns this off while
            // it has focus, and a disabled button drops focus to <body> (round 3).
            aria-disabled={preview.isPending || previewFailed || undefined}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
          <Button variant="secondary" onClick={close}>
            {closing ? 'Keep it open' : 'Keep the courts'}
          </Button>
        </>
      }
    >
      <div ref={body} className="flex flex-col gap-4">
        <p className="text-ink">
          {closing
            ? `Students won't see any of its ${courtsWord(sport.court_count)} until you reopen it. To close it for a few hours only, use Block courts instead.`
            : `The ${retiring === 1 ? 'highest-numbered court' : `${retiring} highest-numbered courts`} will be retired, so students can't book ${retiring === 1 ? 'it' : 'them'} any more. Raise the number later to bring ${retiring === 1 ? 'it' : 'them'} back.`}
        </p>
        {changed && (
          <Banner
            tone="warn"
            text="The bookings changed while this was open. Check the new numbers, then confirm again."
          />
        )}
        {preview.isPending && !previewLoad.failed ? (
          <p className="flex items-center gap-2 text-slate">
            <Spinner size={20} label={null} />
            <span role="status">Checking bookings…</span>
          </p>
        ) : previewFailed ? (
          <Banner
            tone="danger"
            text={getErrorMessage(preview.error ?? previewLoad.error)}
            action={
              <TryAgainButton
                retry={previewLoad}
                failedText="Still couldn't load."
                // The sheet's title: the page heading is behind the sheet.
                focusTarget={() =>
                  body.current?.closest('[role="alertdialog"]')?.querySelector<HTMLElement>('h2')
                }
              />
            }
          />
        ) : data ? (
          <Impact
            preview={data}
            listId={listId}
            sentence={previewSentence(
              data,
              closing ? { kind: 'sport', name: sport.name } : { kind: 'courts', names },
            )}
          />
        ) : null}
        {update.error ? <Banner tone="danger" text={getErrorMessage(update.error)} /> : null}
      </div>
    </Sheet>
  );
}

/** What saving cancels: the sentence, then the first bookings (student, court, day and time). */
function Impact({
  preview,
  listId,
  sentence,
}: {
  preview: SportChangePreview;
  listId: string;
  sentence: string;
}) {
  if (preview.affected_bookings_count === 0) return <Banner tone="info" text={sentence} />;
  const more = preview.affected_bookings_count - preview.bookings.length;
  return (
    <div className="flex flex-col gap-2">
      <Banner tone="warn" text={sentence} />
      <p id={listId} className="font-semibold text-ink">
        Bookings that will be cancelled
      </p>
      {/* Scrolls on its own, so it takes keyboard focus (raters, 22 Dec 2026). */}
      <ul
        aria-labelledby={listId}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-au border border-line p-3 text-[0.9375rem] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-blue"
      >
        {preview.bookings.map((b) => (
          <li key={b.booking_id} className="flex flex-wrap gap-x-2">
            <span className="font-semibold text-ink [overflow-wrap:anywhere]">
              {b.student_name}
            </span>
            {b.booked_by_staff && <StaffBookingTag />}
            <span className="text-slate">
              {b.venue_name} · {formatDate(b.start_time)},{' '}
              {formatTimeRange(b.start_time, b.end_time)}
            </span>
          </li>
        ))}
        {more > 0 && (
          <li className="text-slate">
            …and {more} more (the first {PREVIEW_LISTED} are listed).
          </li>
        )}
      </ul>
    </div>
  );
}
