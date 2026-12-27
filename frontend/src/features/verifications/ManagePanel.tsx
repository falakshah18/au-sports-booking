import {
  CalendarDays,
  CalendarX2,
  CircleCheck,
  CircleX,
  Clock,
  Eye,
  ImageOff,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Permission } from '@/auth/permissions';
import { useCan } from '@/auth/useSession';
import {
  Avatar,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Input,
  Sheet,
  Tag,
  Textarea,
  useToast,
  type TagTone,
} from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminStudent, IdCardSide, VerificationStatus } from '@/lib/api/types';
import { formatShortDate, minutesBetween } from '@/lib/time';
import { IdPhoto, IdZoomSheet } from './IdPhoto';
import { usePhotoStatuses } from './photos';
import { PreviousRejectionNote } from './PreviousRejectionNote';
import { useDeleteIdPhotos, useUpdateUserStatus, useUpdateVerification } from './queries';
import {
  cleanReason,
  PHOTOS_LOADING_TEXT,
  studentName,
  firstName,
  REASON_MAX_LENGTH,
  REASON_MIN_LENGTH,
  EXPIRY_OUT_OF_RANGE_MESSAGE,
  latestVerifiedUntil,
  verifiedUntilOutOfRange,
  visibleLength,
} from './verificationModel';

const STATUS_TAG: Record<
  VerificationStatus,
  { label: string; tone: TagTone; icon: typeof CircleCheck }
> = {
  APPROVED: { label: 'Approved', tone: 'green', icon: CircleCheck },
  PENDING: { label: 'Waiting', tone: 'amber', icon: Clock },
  REVOKED: { label: 'Rejected', tone: 'danger', icon: CircleX },
  EXPIRED: { label: 'Expired', tone: 'neutral', icon: CalendarX2 },
};

export function StatusTag({ status }: { status: VerificationStatus }) {
  const { label, tone, icon } = STATUS_TAG[status];
  return (
    <Tag tone={tone} icon={icon} size="sm">
      {label}
    </Tag>
  );
}

export interface ManagePanelProps {
  student: AdminStudent;
  today: string | undefined;
  layout: 'desktop' | 'mobile';
  /** After a saved end date the panel may switch students; the page moves focus somewhere stable. */
  onDateSaved?: () => void;
}

/**
 * A student who isn't waiting (approved / rejected / expired): set or extend the end date, revoke
 * access (with a reason, approved or expired students) and — Super admin only — delete ID photos.
 */
export function ManagePanel({ student, today, layout, onDateSaved }: ManagePanelProps) {
  const toast = useToast();
  const canDeletePhotos = useCan(Permission.DELETE_ID_PHOTOS);
  const verification = useUpdateVerification();
  // One panel at a time: revoke and delete both end access, so two open at once left the reader
  // guessing which form the buttons below belonged to.
  const [openPanel, setOpenPanel] = useState<'date' | 'revoke' | 'delete' | null>(null);
  const editingDate = openPanel === 'date';
  const dateInputRef = useRef<HTMLInputElement>(null);
  const dateTriggerRef = useRef<HTMLButtonElement>(null);
  const [date, setDate] = useState(student.verified_until ?? '');
  const [dateError, setDateError] = useState<string | null>(null);
  const [zoomSide, setZoomSide] = useState<IdCardSide | null>(null);
  const status = student.verification_status;
  const hasPhotos = student.has_front_photo || student.has_back_photo;
  const name = studentName(student);
  // Stopping access is decided with the card in view: it waits until both photos have loaded, or
  // failed (a student whose photo cannot load can still be stopped).
  const photos = usePhotoStatuses();
  const photosLoading =
    hasPhotos &&
    (['front', 'back'] as const).some(
      (side) => photos.of(student.id, side, student.id_card_uploaded_at) === 'loading',
    );
  const daysLeft =
    status === 'APPROVED' && student.verified_until && today
      ? Math.round(
          minutesBetween(`${today}T00:00:00Z`, `${student.verified_until}T00:00:00Z`) / 1440,
        )
      : null;
  const dateAction =
    status === 'EXPIRED'
      ? 'Extend access'
      : student.verified_until
        ? 'Change end date'
        : 'Set end date';

  // Set from a click until the request settles: `isPending` only arrives with the next render, so a
  // double-click would otherwise send the same change twice (here and in the two sheets below).
  const savingDate = useRef(false);

  /** Set when the date editor closes so focus can return after its trigger button re-renders. */
  const restoreDateFocus = useRef(false);

  useEffect(() => {
    if (editingDate) {
      dateInputRef.current?.focus();
      return;
    }
    if (restoreDateFocus.current) {
      restoreDateFocus.current = false;
      dateTriggerRef.current?.focus();
    }
  }, [editingDate]);

  function closeDate(force = false) {
    if (!force && (savingDate.current || verification.isPending)) return;
    restoreDateFocus.current = true;
    setOpenPanel(null);
  }

  async function saveDate() {
    if (savingDate.current) return;
    if (!date) {
      setDateError('Pick the last day this student can book.');
      return;
    }
    if (today && date < today) {
      setDateError('Pick today or a later date.');
      return;
    }
    if (verifiedUntilOutOfRange(date, today)) {
      // More than 60 months ahead: the server would refuse it (#88).
      setDateError(EXPIRY_OUT_OF_RANGE_MESSAGE);
      return;
    }
    savingDate.current = true;
    try {
      await verification.mutateAsync({ userId: student.id, input: { verified_until: date } });
      toast.show({
        message: `${name} can book until ${formatShortDate(date)}.`,
        tone: 'success',
      });
      closeDate(true);
      onDateSaved?.();
    } catch (error) {
      // A renewal waits for the student to agree to the rules (ADR-014): say so in staff words
      // (the generic copy for this code is written for students).
      setDateError(
        isApiError(error, 'INVALID_ONBOARDING') && error.message
          ? error.message
          : getErrorMessage(error),
      );
    } finally {
      savingDate.current = false;
    }
  }

  return (
    <Card
      as="section"
      padding="lg"
      aria-labelledby="manage-student-name"
      className={layout === 'mobile' ? 'flex flex-col gap-5' : 'flex flex-col gap-5'}
    >
      <div className="flex items-start gap-3">
        <Avatar name={name} tone="gold" size="lg" />
        <div className="min-w-0 flex-1">
          <h2
            id="manage-student-name"
            tabIndex={-1}
            className="font-display text-[1.5rem] leading-tight font-normal text-ink outline-none"
          >
            {name}
          </h2>
          <p className="text-sm wrap-anywhere text-slate">{student.email}</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <StatusTag status={status} />
            {daysLeft !== null && daysLeft <= 30 && (
              <Tag tone="amber" size="sm" icon={Clock}>
                Ends in {daysLeft} day{daysLeft === 1 ? '' : 's'}
              </Tag>
            )}
          </div>
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-slate">
            {status === 'EXPIRED'
              ? 'Access ended'
              : status === 'REVOKED'
                ? 'Access'
                : 'Access until'}
          </dt>
          <dd className="font-semibold text-ink">
            {/* A rejected student keeps the end date they had, but they cannot book now: the date
                alone read as if they still had access until then. */}
            {status === 'REVOKED'
              ? 'Revoked'
              : student.verified_until
                ? formatShortDate(student.verified_until)
                : 'No end date'}
          </dd>
        </div>
      </dl>

      {status === 'REVOKED' && student.rejection?.message && (
        <p className="flex items-start gap-3 rounded-au bg-paper px-4 py-3 text-[0.9375rem] text-ink">
          <Eye
            aria-hidden="true"
            size={20}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-slate"
          />
          <span>
            {firstName(name)} was told: &ldquo;{student.rejection.message}&rdquo;{' '}
            {student.rejection.allow_reupload
              ? 'They can send new photos.'
              : 'They can’t send new photos and were asked to visit the sports office.'}
          </span>
        </p>
      )}

      <PreviousRejectionNote student={student} />

      {hasPhotos ? (
        <div className="grid max-w-md grid-cols-2 gap-3">
          {(['front', 'back'] as const).map((side) => (
            <IdPhoto
              key={side}
              userId={student.id}
              version={student.id_card_uploaded_at}
              name={name}
              side={side}
              zoomHint="Zoom"
              onZoom={() => setZoomSide(side)}
              onStatus={(status) =>
                photos.report(student.id, side, student.id_card_uploaded_at, status)
              }
            />
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-[0.9375rem] text-slate">
          <ImageOff aria-hidden="true" size={18} strokeWidth={2} />
          No ID photos stored for this student.
        </p>
      )}

      {editingDate && (
        <div className="flex flex-col gap-3 rounded-au border border-line p-4">
          <Input
            ref={dateInputRef}
            type="date"
            label="Last day this student can book"
            hint={
              status === 'EXPIRED' ? 'A date in the future gives them access again.' : undefined
            }
            value={date}
            min={today}
            max={latestVerifiedUntil(today)}
            error={dateError ?? undefined}
            onChange={(event) => {
              setDate(event.target.value);
              setDateError(null);
            }}
            wrapperClassName="max-w-xs"
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={verification.isPending} onClick={() => void saveDate()}>
              Save date
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={verification.isPending}
              onClick={() => closeDate()}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        {(status === 'APPROVED' || status === 'EXPIRED') && !editingDate && (
          <Button
            ref={dateTriggerRef}
            variant="secondary"
            size="sm"
            leadingIcon={CalendarDays}
            onClick={() => {
              setDate(student.verified_until ?? '');
              setOpenPanel('date');
            }}
          >
            {dateAction}
          </Button>
        )}
        {(status === 'APPROVED' || status === 'EXPIRED') && (
          <Button
            variant="dangerOutline"
            size="sm"
            leadingIcon={ShieldOff}
            aria-disabled={photosLoading || undefined}
            aria-describedby={photosLoading ? 'manage-photo-block' : undefined}
            onClick={() => {
              if (!photosLoading) setOpenPanel('revoke');
            }}
          >
            Revoke access…
          </Button>
        )}
        {canDeletePhotos && hasPhotos && (
          <Button
            variant="dangerOutline"
            size="sm"
            leadingIcon={Trash2}
            onClick={() => setOpenPanel('delete')}
          >
            Delete ID photos…
          </Button>
        )}
        {photosLoading && (status === 'APPROVED' || status === 'EXPIRED') && (
          <p id="manage-photo-block" role="status" className="basis-full text-sm text-charcoal">
            {PHOTOS_LOADING_TEXT}
          </p>
        )}
      </div>

      {openPanel === 'revoke' && (
        <RevokeSheet student={student} onClose={() => setOpenPanel(null)} />
      )}
      {openPanel === 'delete' && (
        <DeletePhotosSheet student={student} onClose={() => setOpenPanel(null)} />
      )}
      {zoomSide && (
        <IdZoomSheet
          userId={student.id}
          version={student.id_card_uploaded_at}
          name={name}
          detail={student.email}
          initialSide={zoomSide}
          onClose={() => setZoomSide(null)}
        />
      )}
    </Card>
  );
}

function RevokeSheet({ student, onClose }: { student: AdminStudent; onClose: () => void }) {
  const toast = useToast();
  const update = useUpdateUserStatus();
  const [reason, setReason] = useState('');
  // Stopping access is usually not fixable with new photos (H16): unticked by default.
  const [allowReupload, setAllowReupload] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = studentName(student);
  const first = firstName(name);

  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    const message = cleanReason(reason);
    // R1: a reason is compulsory, counted like the API (5-300 visible characters).
    if (visibleLength(message) < REASON_MIN_LENGTH || [...message].length > REASON_MAX_LENGTH) {
      setError(
        `Write the reason ${first} will see (${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters).`,
      );
      return;
    }
    sending.current = true;
    try {
      await update.mutateAsync({
        userId: student.id,
        input: {
          status: 'REVOKED',
          reason_code: 'OTHER',
          reason: message,
          // A stale click (someone else already changed this student) is a 409, not a revoke.
          expected_status: student.verification_status,
          allow_reupload: allowReupload,
        },
      });
      toast.show({
        // No claim about bookings: the API gives no count, so "their bookings were cancelled" was
        // said even when they had none (raters, 22 Dec 2026). The confirm said what happens.
        message: `${name}'s access was revoked and we've emailed them why.`,
      });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      sending.current = false;
    }
  }

  // A revoke already on its way keeps the sheet open: its answer (and the email it sent) is not lost.
  function close() {
    if (sending.current || update.isPending) return;
    onClose();
  }

  return (
    <Sheet
      open
      onClose={close}
      role="alertdialog"
      title={`Revoke ${first}'s access?`}
      description={
        allowReupload
          ? `${first} won't be able to book. They can send new ID photos to ask for access again.`
          : `${first} won't be able to book. They are asked to visit the sports office to talk about it.`
      }
      footer={
        <>
          <Button variant="danger" loading={update.isPending} onClick={() => void submit()}>
            Revoke access and tell {first}
          </Button>
          <Button variant="secondary" disabled={update.isPending} onClick={close}>
            Keep access
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        {/* TODO(contract): no endpoint gives the number of bookings this would cancel, so the
            consequence is described without a count. */}
        <ul className="list-disc space-y-1.5 pl-5 text-ink">
          <li>
            Every booking of theirs that hasn&apos;t ended yet is cancelled, including a game in
            progress, and goes back to their daily limit.
          </li>
          <li>
            {first} gets an email that their access was revoked, with your reason, and an email
            about the cancelled bookings.
          </li>
        </ul>
        <Textarea
          label={`Reason ${first} will see`}
          hint="It is shown in the app and sent by email."
          value={reason}
          maxLength={REASON_MAX_LENGTH}
          onChange={(event) => {
            setReason(event.target.value);
            setError(null);
          }}
          error={error ?? undefined}
          required
        />
        <Checkbox
          label={`Let ${first} send new photos to ask again`}
          description={
            allowReupload
              ? `${first} can send new ID photos from the app.`
              : `${first} can’t send new photos and is asked to visit the sports office.`
          }
          checked={allowReupload}
          onChange={(event) => setAllowReupload(event.target.checked)}
        />
        {reason.trim() && (
          <p className="flex items-start gap-3 rounded-au bg-paper px-4 py-3 text-[0.9375rem] text-ink">
            <Eye
              aria-hidden="true"
              size={20}
              strokeWidth={2}
              className="mt-0.5 shrink-0 text-slate"
            />
            <span>
              {first} will see: &ldquo;{reason.trim()}&rdquo;
            </span>
          </p>
        )}
      </div>
    </Sheet>
  );
}

function DeletePhotosSheet({ student, onClose }: { student: AdminStudent; onClose: () => void }) {
  const toast = useToast();
  const remove = useDeleteIdPhotos();
  const [error, setError] = useState<string | null>(null);
  const name = studentName(student);
  const first = firstName(name);

  // api-design.md: APPROVED / PENDING students go back to /onboarding (an APPROVED one loses
  // access and their bookings); REVOKED / EXPIRED students keep their status and only lose photos.
  const status = student.verification_status;
  const endsAccess = status === 'APPROVED' || status === 'PENDING';

  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    try {
      await remove.mutateAsync(student.id);
      toast.show({
        message:
          status === 'APPROVED'
            ? `${name}'s ID photos were deleted. They need to send new photos before booking again.`
            : `${name}'s ID photos were deleted.`,
      });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      sending.current = false;
    }
  }

  // Deleting photos cannot be undone: the dialog waits for the answer of the delete on its way.
  function cancel() {
    if (sending.current || remove.isPending) return;
    onClose();
  }

  return (
    <ConfirmDialog
      open
      title={`Delete ${first}'s ID photos?`}
      confirmLabel={endsAccess ? 'Delete photos and end access' : 'Delete photos'}
      cancelLabel="Keep photos"
      loading={remove.isPending}
      onConfirm={() => void submit()}
      onCancel={cancel}
      body={
        <>
          <p className="text-slate">
            Only do this when the student asks for it. Until then, photos are kept so staff can
            re-check the student.
          </p>
          {error && <Banner tone="danger" text={error} />}
          <ul className="list-disc space-y-1.5 pl-5 text-ink">
            <li>Both photos are deleted for good. This can&apos;t be undone.</li>
            {endsAccess ? (
              <li>
                {first} goes back to waiting: their access end date and photo consent are cleared,
                and they have to send new ID photos before booking again.
              </li>
            ) : (
              <li>
                {first} stays {status === 'EXPIRED' ? 'expired' : 'rejected'} and still can&apos;t
                book. Their photo consent is cleared, and they have to send new ID photos to be
                checked again.
              </li>
            )}
            {status === 'APPROVED' && (
              <li>
                Every booking of theirs that hasn&apos;t ended yet is cancelled and goes back to
                their daily limit. {first} gets an email about it.
              </li>
            )}
          </ul>
        </>
      }
    />
  );
}
