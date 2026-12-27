import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Avatar, Banner, Button, IconButton, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getAdminStudent, updateUserStatus } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import type { AdminStudent, IdCardSide, RejectionCode } from '@/lib/api/types';
import { ExpiryLine } from './ExpiryLine';
import { focusWasLost } from './focus';
import { IdPhoto, IdZoomSheet } from './IdPhoto';
import { usePhotoStatuses, useSeenPhotos } from './photos';
import { PreviousRejectionNote } from './PreviousRejectionNote';
import { useUpdateUserStatus } from './queries';
import { RejectSheet } from './RejectSheet';
import {
  studentName,
  firstName,
  sentLine,
  shortcutUndo,
  PHOTOS_DELETED_MESSAGE,
  SOMEONE_ELSE_MESSAGE,
  EXPIRY_OUT_OF_RANGE_MESSAGE,
  PHOTOS_FAILED_TEXT,
  PHOTOS_LOADING_TEXT,
  verifiedUntilOutOfRange,
  waitedShort,
} from './verificationModel';

export interface ReviewPanelProps {
  student: AdminStudent;
  /**
   * 0-based position in the waiting queue and the queue length ("1 of 7"); `null` once the open
   * student is no longer in the page of the list on screen.
   */
  index: number | null;
  total: number;
  layout: 'desktop' | 'mobile';
  nowMs: number | null;
  today: string | undefined;
  onPrevious: () => void;
  onNext: () => void;
  /** Just before an approve/reject is sent (so the page doesn't mistake our own for someone else's). */
  onDeciding: (id: string) => void;
  /** After approve/reject (or a 409): open the next student. */
  onDecided: () => void;
  /** The student sent new photos meanwhile: keep this student open (they move in the queue). */
  onKeep: () => void;
  /** Why there is nothing to decide any more (someone else did, or the photos or account are gone). */
  gone?: string | null;
  /** "Next student waiting", under that notice. */
  onMoveOn?: () => void;
  /**
   * Move focus to the student's name when the panel opens: after a decision the old panel (and the
   * focused button) is gone, and focus would fall to the page (WCAG 2.4.3; raters, 22 Dec 2026).
   */
  focusOnMount?: boolean;
  /** Focus was moved there: the request is used up (a later panel must not take focus too). */
  onFocused?: () => void;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/** The student's name: wraps anywhere, so a long unbroken name never widens the page. */
const NAME_CLASSES =
  'font-display text-[1.5rem] leading-tight font-normal text-ink [overflow-wrap:anywhere]';

/**
 * Review one waiting student (AD03 desktop, AM04 mobile): name, email, both ID photos, the date
 * the approval will last until, "Reject…" and the green "Approve ID".
 * Desktop shortcuts, only while focus is inside the panel (WCAG 2.1.4): A approve (after 5 s, with
 * Undo) · R reject · → next (← previous).
 */
export function ReviewPanel({
  student,
  index,
  total,
  layout,
  nowMs,
  today,
  onPrevious,
  onNext,
  onDeciding,
  onDecided,
  onKeep,
  gone = null,
  onMoveOn,
  focusOnMount = false,
  onFocused,
}: ReviewPanelProps) {
  const toast = useToast();
  const status = useUpdateUserStatus();
  const [expiry, setExpiry] = useState<string | null>(null);
  const [editingExpiry, setEditingExpiry] = useState(false);
  const [expiryError, setExpiryError] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [zoomSide, setZoomSide] = useState<IdCardSide | null>(null);
  const expiryRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Bumped to move focus to the date field once it is on screen.
  const [focusExpiry, setFocusExpiry] = useState(0);
  useEffect(() => {
    if (focusExpiry > 0) expiryRef.current?.focus();
  }, [focusExpiry]);
  const focusTaken = useEffectEvent(() => onFocused?.());
  useEffect(() => {
    if (!focusOnMount) return;
    // Only if focus went with the panel that closed: the admin may have moved to the search box
    // during the A wait or a slow approve, and must keep it there (round 3, staff-r2-1).
    if (focusWasLost()) headingRef.current?.focus();
    focusTaken();
  }, [focusOnMount]);
  const desktop = layout === 'desktop';
  const name = studentName(student);
  const first = firstName(name);
  // The images show the photos on file now; Approve and Reject are about the ones first shown.
  const photosSeen = useSeenPhotos([student]);
  const seenAt = photosSeen.at(student.id);
  // No decision is accepted until the photos on screen now are drawn: a press while new ones were
  // still loading decided on something nobody had seen. Rejecting a photo that cannot load stays
  // possible, once the load has ended. The server still checks `seenAt`.
  const photos = usePhotoStatuses();
  const [front, back] = (['front', 'back'] as const).map((side) =>
    photos.of(student.id, side, student.id_card_uploaded_at),
  );
  const canApprove = front === 'loaded' && back === 'loaded';
  const canReject = front !== 'loading' && back !== 'loading';
  const photoBlock = !canReject ? PHOTOS_LOADING_TEXT : canApprove ? null : PHOTOS_FAILED_TEXT;

  /** 409: another approver got there first. Tell the user and open the next student. */
  function handleStale() {
    toast.show({ message: SOMEONE_ELSE_MESSAGE, tone: 'danger' });
    setRejectOpen(false);
    onDecided();
  }

  /** A failed request's toast. A 401 is already said once by the session handler (raters 22 Dec). */
  function showError(error: unknown) {
    if (isApiError(error, 'UNAUTHENTICATED')) return;
    toast.show({ message: getErrorMessage(error), tone: 'danger' });
  }

  /**
   * `409 ID_PHOTOS_CHANGED`: the student sent new photos (stay and look again), or a staff member
   * deleted them (nothing to approve: say so and move on).
   */
  async function handlePhotosChanged(error: unknown, moveOn: boolean) {
    const deleted = await getAdminStudent(student.id).then(
      (fresh) => !fresh.id_card_uploaded_at || fresh.verification_status !== 'PENDING',
      () => false,
    );
    if (deleted) {
      toast.show({ message: PHOTOS_DELETED_MESSAGE, tone: 'danger' });
      if (moveOn) onDecided();
    } else {
      // Stay on this student: the list refetches, so the new photos show here.
      toast.show({ message: getErrorMessage(error), tone: 'danger' });
      photosSeen.refuse(student.id);
      if (moveOn) onKeep();
    }
  }

  /**
   * Set from the first A / Approve / Reject until the request settles. `status.isPending` only
   * arrives with a later render, so a quick second press would send a second PATCH, get a 409 and
   * be taken for someone else's decision (and skip a student).
   */
  const deciding = useRef(false);

  /**
   * `moveOn: false` when the panel is closing anyway (an A shortcut sent as the panel left).
   * `keepalive`: the page is going away (`pagehide`), so the request starts here, at once, and the
   * browser finishes it after the page has gone (F-03).
   */
  async function approve({
    moveOn = true,
    keepalive = false,
  }: { moveOn?: boolean; keepalive?: boolean } = {}) {
    if (deciding.current) return;
    if (expiry && verifiedUntilOutOfRange(expiry, today)) {
      // Before today or more than 60 months ahead (#88): the server would refuse it, so say it at
      // the field now and send nothing.
      setExpiryError(EXPIRY_OUT_OF_RANGE_MESSAGE);
      setEditingExpiry(true);
      setFocusExpiry((n) => n + 1);
      return;
    }
    deciding.current = true;
    onDeciding(student.id);
    const input = {
      status: 'APPROVED',
      expected_status: 'PENDING',
      ...(expiry ? { verified_until: expiry } : {}),
      // Photos the student replaced after they were opened come back as 409 too.
      expected_id_card_uploaded_at: seenAt,
    } as const;
    // Before any await: the mutation starts its request a few microtasks later.
    const sent = keepalive ? updateUserStatus(student.id, input, { keepalive: true }) : undefined;
    // Its failure is handled below (through the mutation), never reported as unhandled meanwhile.
    void sent?.catch(() => undefined);
    try {
      await status.mutateAsync({ userId: student.id, input, sent });
      toast.show({
        message: `Approved. ${first} will get an email.`,
        icon: Check,
        tone: 'success',
      });
      if (moveOn) onDecided();
    } catch (error) {
      if (isApiError(error, 'INVALID_STATUS_TRANSITION')) {
        if (moveOn) handleStale();
        else toast.show({ message: SOMEONE_ELSE_MESSAGE, tone: 'danger' });
      } else if (isApiError(error, 'VERIFICATION_EXPIRY_REQUIRED')) {
        // The server refused the picked end date (before today or over 60 months ahead).
        // When flushed on unmount or pagehide (moveOn: false), inline state updates are lost —
        // show a toast instead so the refusal is never dropped silently.
        if (moveOn) {
          setExpiryError(getErrorMessage(error));
          setEditingExpiry(true);
          setFocusExpiry((n) => n + 1);
        } else {
          toast.show({ message: getErrorMessage(error), tone: 'danger' });
        }
      } else if (isApiError(error, 'ID_PHOTOS_CHANGED')) {
        await handlePhotosChanged(error, moveOn);
      } else if (isApiError(error, 'INVALID_ONBOARDING') && error.message) {
        // Staff-facing reasons the generic student copy would hide: the student hasn't sent their
        // details and photos yet, or hasn't agreed to newly published rules (#86, 16 Dec 2026).
        toast.show({ message: error.message, tone: 'danger' });
      } else {
        showError(error);
      }
    } finally {
      deciding.current = false;
    }
  }

  /** The A shortcut's approval, waiting `shortcutUndo.ms` with an Undo toast. */
  const pendingShortcut = useRef<{ timer: number; toastId: string } | null>(null);
  const [shortcutWaiting, setShortcutWaiting] = useState(false);

  function cancelShortcut({ dismiss = false }: { dismiss?: boolean } = {}) {
    const pending = pendingShortcut.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingShortcut.current = null;
    setShortcutWaiting(false);
    if (dismiss) toast.dismiss(pending.toastId);
  }

  // The wait sends the approval as it stands when the wait ends: an end date picked meanwhile
  // goes with it (it used to send the date from when A was pressed).
  const latestApprove = useRef(approve);
  useEffect(() => {
    latestApprove.current = approve;
  });

  function approveFromShortcut() {
    if (deciding.current || pendingShortcut.current || !canApprove) return;
    if (shortcutUndo.ms <= 0 || (expiry && verifiedUntilOutOfRange(expiry, today))) {
      void approve();
      return;
    }
    const toastId = toast.show({
      message: `Approving ${first}…`,
      icon: Check,
      duration: shortcutUndo.ms,
      action: {
        label: 'Undo',
        onClick: () => {
          cancelShortcut();
          toast.show({ message: `Not approved. ${first} is still waiting.` });
          headingRef.current?.focus();
        },
      },
    });
    const timer = window.setTimeout(() => {
      pendingShortcut.current = null;
      setShortcutWaiting(false);
      toast.dismiss(toastId);
      void latestApprove.current();
    }, shortcutUndo.ms);
    pendingShortcut.current = { timer, toastId };
    setShortcutWaiting(true);
  }

  // The panel closes (another student, another page) while an A is waiting: the approver pressed
  // A on purpose and did not undo, so it is sent now rather than lost.
  const flushShortcut = useEffectEvent(() => {
    const pending = pendingShortcut.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingShortcut.current = null;
    toast.dismiss(pending.toastId);
    void approve({ moveOn: false });
  });
  useEffect(() => () => flushShortcut(), []);

  // The page itself goes away while an A is waiting (reload, tab closed, another site): React
  // unmounts nothing then, so the approval was lost although the panel promised it (QA 25 Dec
  // 2026, F-03). It is sent at once instead, with keepalive. Undo has already cleared it, and
  // clearing it here first means the timer and the unmount never send it a second time. A page
  // kept for Back (`persisted`) comes back with the answer shown, as for any approval.
  const sendShortcutNow = useEffectEvent(() => {
    const pending = pendingShortcut.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingShortcut.current = null;
    setShortcutWaiting(false);
    toast.dismiss(pending.toastId);
    void approve({ keepalive: true });
  });
  useEffect(() => {
    const onPageHide = () => sendShortcutNow();
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);

  // From the tap until the rejection settles, so Escape cannot close the sheet before its answer.
  const rejecting = useRef(false);
  const [sendRejecting, setSendRejecting] = useState(false);

  /**
   * "Reject…" while an A is waiting: the approver changed their mind, so the waiting approval is
   * cancelled before the sheet opens (it used to go through while they picked a reason).
   */
  function openReject() {
    if (!canReject) return;
    cancelShortcut({ dismiss: true });
    setRejectOpen(true);
  }

  async function reject(reasonCode: RejectionCode, message: string, allowReupload: boolean) {
    if (deciding.current) return;
    cancelShortcut();
    deciding.current = true;
    rejecting.current = true;
    // `status` is shared with Approve: `status.isPending` alone cannot tell the two apart.
    setSendRejecting(true);
    onDeciding(student.id);
    try {
      await status.mutateAsync({
        userId: student.id,
        input: {
          status: 'REVOKED',
          reason_code: reasonCode,
          reason: message,
          expected_status: 'PENDING',
          allow_reupload: allowReupload,
          expected_id_card_uploaded_at: seenAt,
        },
      });
      setRejectOpen(false);
      toast.show({ message: `Rejected. ${first} will get an email.` });
      onDecided();
    } catch (error) {
      if (isApiError(error, 'INVALID_STATUS_TRANSITION')) {
        handleStale();
      } else if (isApiError(error, 'ID_PHOTOS_CHANGED')) {
        // The sheet covers the photos: close it so the new ones can be looked at.
        setRejectOpen(false);
        await handlePhotosChanged(error, true);
      } else {
        showError(error);
      }
    } finally {
      rejecting.current = false;
      setSendRejecting(false);
      deciding.current = false;
    }
  }

  // Why there is nothing left to decide. Not while this panel's own decision is settling: the list
  // and the student refetch before the reply is in, and they are then decided, by us.
  const over = status.isPending ? null : gone;
  // An A still waiting is dropped; the buttons go, so focus that was on one moves to the name.
  const closeDecision = useEffectEvent(() => {
    cancelShortcut({ dismiss: true });
    if (focusWasLost()) headingRef.current?.focus();
  });
  useEffect(() => {
    if (over) closeDecision();
  }, [over]);

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (over && (event.key.toLowerCase() === 'a' || event.key.toLowerCase() === 'r')) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target) || document.querySelector('[aria-modal="true"]')) return;
    const key = event.key.toLowerCase();
    if (key === 'a') {
      event.preventDefault();
      approveFromShortcut();
    } else if (key === 'r') {
      event.preventDefault();
      if (!pendingShortcut.current && canReject) setRejectOpen(true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onNext();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onPrevious();
    }
  });

  // Listened to on the panel itself, not the window: the keys work only while focus is inside the
  // review panel (WCAG 2.1.4), never from the list, the filters or a button elsewhere. A native
  // listener, so keys typed in a sheet (portalled to <body>) never reach it.
  useEffect(() => {
    const panel = panelRef.current;
    if (!desktop || !panel) return;
    const handler = (event: KeyboardEvent) => onShortcut(event);
    panel.addEventListener('keydown', handler);
    return () => panel.removeEventListener('keydown', handler);
  }, [desktop]);

  const expiryLine = (
    <ExpiryLine
      student={student}
      value={expiry}
      onChange={(value) => {
        setExpiry(value);
        setExpiryError(null);
      }}
      editing={editingExpiry}
      onEdit={setEditingExpiry}
      error={expiryError}
      minDate={today}
      inputRef={expiryRef}
    />
  );

  const sheets = (
    <>
      {rejectOpen && !over && (
        <RejectSheet
          studentName={name}
          submitting={status.isPending || sendRejecting}
          onReject={(code, message, allowReupload) => void reject(code, message, allowReupload)}
          onClose={() => {
            if (!rejecting.current && !status.isPending) setRejectOpen(false);
          }}
        />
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
    </>
  );

  const waited =
    student.id_card_uploaded_at && nowMs !== null
      ? waitedShort(student.id_card_uploaded_at, nowMs)
      : null;
  const approving = (status.isPending && !rejectOpen && !sendRejecting) || shortcutWaiting;
  const offPage = over ? 'No longer waiting' : 'Now on another page';
  const position = index === null ? offPage : `Student ${index + 1} of ${total}`;
  const approveClick = () => {
    if (canApprove) void approve();
  };
  const goneNotice = over && (
    <div className="flex flex-col items-start gap-3">
      <div role="alert">
        <Banner tone="warn" text={over} />
      </div>
      {onMoveOn && (
        <Button variant="secondary" trailingIcon={ChevronRight} onClick={onMoveOn}>
          Next student waiting
        </Button>
      )}
    </div>
  );
  const blockedLine = photoBlock && (
    <p id="review-photo-block" role="status" className="text-sm font-semibold text-charcoal">
      {photoBlock}
    </p>
  );
  const describedBy = photoBlock ? 'review-photo-block' : undefined;
  const photo = (side: IdCardSide) => (
    <IdPhoto
      key={side}
      userId={student.id}
      version={student.id_card_uploaded_at}
      name={name}
      side={side}
      zoomHint="Zoom"
      onZoom={() => setZoomSide(side)}
      onStatus={(loaded) => photos.report(student.id, side, student.id_card_uploaded_at, loaded)}
    />
  );

  if (!desktop) {
    return (
      <div className="flex flex-col gap-4 pb-28 [@media(max-height:500px)]:pb-0">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-slate">{position}</p>
          {(total > 1 || index === null) && (
            <Button
              variant="ghost"
              size="sm"
              trailingIcon={ChevronRight}
              className="-mr-4"
              onClick={onNext}
            >
              Skip
            </Button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Avatar name={name} tone="gold" size="lg" />
          <div className="min-w-0">
            <h2 id="review-student-name" ref={headingRef} tabIndex={-1} className={NAME_CLASSES}>
              {name}
            </h2>
            {/* The address may break anywhere; "sent 53 min ago" never splits (raters 22 Dec). */}
            <p className="text-[0.9375rem] text-slate">
              <span className="[overflow-wrap:anywhere]">{student.email}</span>
              {waited && (
                <>
                  {' · '}
                  <span className="whitespace-nowrap">sent {waited} ago</span>
                </>
              )}
            </p>
          </div>
        </div>
        <PreviousRejectionNote student={student} />
        {/* Both sides side by side, in the shape of each photo (portrait card or landscape shot). */}
        {goneNotice}
        {!over && (
          <>
            <div className="grid grid-cols-2 gap-3">{(['front', 'back'] as const).map(photo)}</div>
            {expiryLine}
          </>
        )}
        {/* Fixed above the bottom tabs, with the page's 20 px gutter. On a short screen (a phone on
            its side, 400% zoom) it joins the page instead, so it never hides the photos; toasts
            rise above it while it is fixed (index.css, [data-action-bar]). Joined, it pulls out by
            the page's own gutter (StaffLayout's main: 20 px, or the notch side's safe area), so its
            rules reach the screen edges and the buttons line up with the photos. */}
        {!over && (
          <div
            data-action-bar=""
            className={
              'fixed inset-x-0 bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] z-20 flex flex-wrap gap-3 border-t border-line bg-white py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] lg:hidden ' +
              '[@media(max-height:500px)]:static [@media(max-height:500px)]:-mr-[max(1.25rem,env(safe-area-inset-right))] [@media(max-height:500px)]:-ml-[max(1.25rem,env(safe-area-inset-left))] [@media(max-height:500px)]:border-b'
            }
          >
            {/* Above the buttons: the bar is fixed at the bottom, so they never move. */}
            {blockedLine && <div className="basis-full">{blockedLine}</div>}
            {/* min-w-0 and no icons below 360 px: with 130% text "Approve" ran past a 320 px
              screen (super admin raters, 22 Dec 2026). */}
            <Button
              variant="dangerOutline"
              leadingIcon={X}
              className="min-w-0 flex-1 px-3 max-[359px]:[&>svg]:hidden"
              aria-disabled={!canReject || undefined}
              aria-describedby={describedBy}
              onClick={openReject}
            >
              Reject…
            </Button>
            <Button
              variant="success"
              leadingIcon={Check}
              className="min-w-0 flex-[1.4] px-3 max-[359px]:[&>svg]:hidden"
              loading={status.isPending && !rejectOpen && !sendRejecting}
              aria-disabled={!canApprove || undefined}
              aria-describedby={describedBy}
              onClick={approveClick}
            >
              Approve
            </Button>
          </div>
        )}
        {sheets}
      </div>
    );
  }

  return (
    // A Card's look (white, hairline border, lg padding) on a <section> the keys listen on.
    <section
      ref={panelRef}
      aria-labelledby="review-student-name"
      className="flex flex-col gap-5 rounded-au border border-line bg-white p-5 md:p-6"
    >
      {/* Wraps when the panel is narrow (a 1280px laptop with the sidebar and the list beside it),
          so "Student 1 of 7" and the arrows move under the name instead of squeezing it. */}
      <div className="flex flex-wrap items-start gap-3">
        <Avatar name={name} tone="gold" size="lg" />
        <div className="min-w-0 flex-1 basis-48">
          <h2 id="review-student-name" ref={headingRef} tabIndex={-1} className={NAME_CLASSES}>
            {name}
          </h2>
          <p className="text-sm text-slate">
            <span className="[overflow-wrap:anywhere]">{student.email}</span>
            {' · '}
            <span className="whitespace-nowrap">
              {sentLine(student.id_card_uploaded_at, nowMs)}
            </span>
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-sm text-slate tabular-nums">{position}</span>
          <IconButton
            icon={ChevronLeft}
            label="Previous student"
            variant="secondary"
            disabled={index === 0}
            onClick={onPrevious}
          />
          <IconButton
            icon={ChevronRight}
            label="Next student"
            variant="secondary"
            disabled={index !== null && index >= total - 1}
            onClick={onNext}
          />
        </div>
      </div>

      <PreviousRejectionNote student={student} />

      {goneNotice}
      {!over && (
        <>
          <div className="grid max-w-md grid-cols-2 gap-4">
            {(['front', 'back'] as const).map(photo)}
          </div>
          {expiryLine}
        </>
      )}

      {/* Sticky at the bottom of the window while the panel is taller than it (a 1366 x 768 laptop,
          a tablet on its side), so Approve is always in view without a scroll. Two equal buttons
          on one row; the keys hint has its own line and is hidden on touch screens. */}
      {!over && (
        <div
          data-action-bar=""
          className="sticky bottom-0 z-10 -mx-5 -mb-5 flex flex-col gap-2 rounded-b-au border-t border-line bg-white px-5 pt-4 pb-5 md:-mx-6 md:-mb-6 md:px-6 md:pb-6"
        >
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="dangerOutline"
              leadingIcon={X}
              aria-disabled={!canReject || undefined}
              aria-describedby={describedBy}
              onClick={openReject}
            >
              Reject…
            </Button>
            <Button
              variant="success"
              leadingIcon={Check}
              loading={approving}
              aria-keyshortcuts="A"
              aria-disabled={!canApprove || undefined}
              aria-describedby={describedBy}
              onClick={approveClick}
            >
              Approve ID
            </Button>
          </div>
          {/* One cell for the keys hint and the loading line, always as tall as the taller, so the
              buttons never move while the photos load. */}
          <div className="grid text-sm">
            <p
              className={cn(
                'col-start-1 row-start-1 text-slate [@media(pointer:coarse)]:invisible',
                blockedLine && 'invisible',
              )}
              aria-hidden="true"
            >
              Keys while you're in this panel: A approve (5 seconds to undo) · R reject · → next
            </p>
            {blockedLine && <div className="col-start-1 row-start-1">{blockedLine}</div>}
          </div>
        </div>
      )}
      {sheets}
    </section>
  );
}
