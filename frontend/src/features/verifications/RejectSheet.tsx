import { useState } from 'react';
import { Button, Checkbox, Chip, Sheet, Textarea } from '@/components/ui';
import type { RejectionCode } from '@/lib/api/types';
import {
  cleanReason,
  firstName,
  QUICK_REASONS,
  REASON_MAX_LENGTH,
  REASON_MIN_LENGTH,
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

  function submit() {
    const message = cleanReason(text);
    if (visibleLength(message) < REASON_MIN_LENGTH) {
      setError(
        `Write a short message for ${first} (${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters).`,
      );
      return;
    }
    onReject(quick?.code ?? 'OTHER', message, allowReupload);
  }

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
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
                setText(r.message);
                setError(null);
              }}
            >
              {r.label}
            </Chip>
          ))}
        </div>
        <Textarea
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
        <Checkbox
          label={`Let ${first} send new photos`}
          description={
            allowReupload
              ? 'Untick if the problem can’t be fixed with new photos.'
              : `${first} can’t send new photos and is asked to visit the sports office.`
          }
          checked={allowReupload}
          onChange={(event) => setAllowReupload(event.target.checked)}
        />
      </div>
    </Sheet>
  );
}
