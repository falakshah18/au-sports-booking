import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Chip, Sheet, Textarea } from '@/components/ui';
import type { RejectionCode } from '@/lib/api/types';
import {
  cleanReason,
  firstName,
  QUICK_REASONS,
  REASON_MAX_LENGTH,
  REASON_MIN_LENGTH,
  reasonMessage,
  visibleLength,
} from './verificationModel';

export interface RejectSheetProps {
  /** The one student being rejected (rejecting is never done for several at once). */
  studentName: string;
  submitting: boolean;
  /**
   * Called with the reason code, the exact message the student will read (sent as `reason`) and
   * whether they may send new photos themselves (`allow_reupload`, decision H16).
   */
  onReject: (reasonCode: RejectionCode, message: string, allowReupload: boolean) => void;
  onClose: () => void;
}

/**
 * AM05 "Why are you rejecting it?" (open item 22, product owner, 19 Dec 2026): four one-tap quick
 * reasons that fill the message box, the box itself (compulsory, still editable, exactly what the
 * student reads on /rejected and in the email), whether they may send new photos (ticked by
 * default: most reasons are fixable; untick to ask them to visit the sports office, H16), and a
 * button that names the outcome. One student at a time: every rejection needs its own reason
 * (18 Dec 2026). The tapped reason gives the `reason_code` while its text is in the box (edited or
 * not); a message written from scratch, or after clearing the box, is `OTHER`.
 */
export function RejectSheet({ studentName, submitting, onReject, onClose }: RejectSheetProps) {
  const [quickId, setQuickId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [allowReupload, setAllowReupload] = useState(true);
  const first = firstName(studentName);
  const quick = QUICK_REASONS.find((r) => r.id === quickId);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Bumped by an empty submit: the box (and its error) can sit below the sticky footer on a short
  // phone, so it is brought into view and focused, or the button would look dead (raters 22 Dec).
  const [showBox, setShowBox] = useState(0);
  useEffect(() => {
    if (showBox === 0) return;
    boxRef.current?.focus({ preventScroll: true });
    boxRef.current?.scrollIntoView?.({ block: 'center' });
  }, [showBox]);

  function submit() {
    const message = cleanReason(text);
    if (visibleLength(message) < REASON_MIN_LENGTH) {
      setError(
        `Write a short message for ${first} (${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters).`,
      );
      setShowBox((n) => n + 1);
      return;
    }
    onReject(quick?.code ?? 'OTHER', message, allowReupload);
  }

  // Escape and the close button wait for the rejection already on its way: closing now would
  // throw away its answer and leave the screen looking untouched.
  function close() {
    if (submitting) return;
    onClose();
  }

  /** The re-upload choice changes: an untouched quick reason follows it ("retake" vs "visit"). */
  function changeReupload(next: boolean) {
    setAllowReupload(next);
    if (quick && text === reasonMessage(quick, !next)) setText(reasonMessage(quick, next));
  }

  const atLimit = text.length >= REASON_MAX_LENGTH;

  return (
    <Sheet
      open
      onClose={close}
      role="alertdialog"
      // At 400% zoom (or a phone on its side) the header and footer alone fill the panel, so the
      // whole panel scrolls instead and "Reject and tell" can always be reached (raters 22 Dec).
      className="[@media(max-height:500px)]:block [@media(max-height:500px)]:overflow-y-auto"
      title="Why are you rejecting it?"
      description={
        allowReupload
          ? `Tap a reason or write your own. ${first} sees this message and can send new photos.`
          : `Tap a reason or write your own. ${first} sees this message and is asked to visit the sports office.`
      }
      footer={
        <Button variant="danger" fullWidth loading={submitting} onClick={submit}>
          Reject and tell {first}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <div role="group" aria-label="Quick reasons" className="flex flex-wrap gap-2">
          {QUICK_REASONS.map((r) => (
            <Chip
              key={r.id}
              selected={quickId === r.id}
              className="h-auto min-h-11 py-2 text-left"
              onClick={() => {
                setQuickId(r.id);
                setText(reasonMessage(r, allowReupload));
                setError(null);
              }}
            >
              {r.label}
            </Chip>
          ))}
        </div>
        <div>
          <Textarea
            ref={boxRef}
            label={`Message for ${first}`}
            hint={`${first} reads exactly this. One or two short sentences: what's wrong and what to do.`}
            value={text}
            rows={4}
            maxLength={REASON_MAX_LENGTH}
            onChange={(event) => {
              const value = event.target.value;
              setText(value);
              if (value.trim() === '') setQuickId(null);
              setError(null);
            }}
            error={error ?? undefined}
            required
          />
          {/* A paste over 300 characters is cut by maxLength: the counter and the limit line say so
              instead of losing the end without notice (raters, 22 Dec 2026). */}
          <p className="mt-1 flex justify-between gap-3 text-sm text-slate">
            <span aria-live="polite">{atLimit ? 'That’s the limit.' : ''}</span>
            <span aria-hidden="true" className={atLimit ? 'font-semibold text-ink' : undefined}>
              {text.length} / {REASON_MAX_LENGTH}
            </span>
          </p>
        </div>
        <Checkbox
          label={`Let ${first} send new photos`}
          description={
            allowReupload
              ? 'Untick if the problem can’t be fixed with new photos.'
              : `${first} can’t send new photos and is asked to visit the sports office.`
          }
          checked={allowReupload}
          onChange={(event) => changeReupload(event.target.checked)}
        />
      </div>
    </Sheet>
  );
}
