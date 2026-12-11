import { Eye } from 'lucide-react';
import { useState } from 'react';
import { Button, Radio, RadioGroup, Sheet, Textarea } from '@/components/ui';
import { firstName, REJECT_REASONS, type RejectReasonId } from './verificationModel';

export interface RejectSheetProps {
  studentName: string;
  submitting: boolean;
  /** Called with the exact message the student will read (sent as the `reason`). */
  onReject: (message: string) => void;
  onClose: () => void;
}

const MAX_MESSAGE = 200;

/**
 * AM05 "Why are you rejecting it?": five one-tap reasons, a short message for "Other", a preview
 * of exactly what the student will read, and a button that names the outcome.
 */
export function RejectSheet({ studentName, submitting, onReject, onClose }: RejectSheetProps) {
  const [reasonId, setReasonId] = useState<RejectReasonId>('blurry');
  const [other, setOther] = useState('');
  const [error, setError] = useState<string | null>(null);
  const first = firstName(studentName);
  const reason = REJECT_REASONS.find((r) => r.id === reasonId)!;
  const message = reason.message ?? other.trim();

  function submit() {
    if (!message) {
      setError(`Write a short message for ${first}.`);
      return;
    }
    onReject(message);
  }

  return (
    <Sheet
      open
      onClose={onClose}
      role="alertdialog"
      title="Why are you rejecting it?"
      description="Pick one. The student sees this message and can send new photos."
      footer={
        <Button variant="danger" fullWidth loading={submitting} onClick={submit}>
          Reject and tell {first}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <RadioGroup legend="Reason" hideLegend>
          {REJECT_REASONS.map((r) => (
            <Radio
              key={r.id}
              name="reject-reason"
              value={r.id}
              checked={reasonId === r.id}
              onChange={() => {
                setReasonId(r.id);
                setError(null);
              }}
              label={r.label}
              className="rounded-xl border border-line px-4 py-3 has-[:checked]:border-2 has-[:checked]:border-au-red has-[:checked]:bg-au-red-tint/60"
            />
          ))}
        </RadioGroup>
        {reasonId === 'other' && (
          <Textarea
            label={`Message for ${first}`}
            hint="One or two short sentences: what's wrong and what to do."
            value={other}
            maxLength={MAX_MESSAGE}
            onChange={(event) => {
              setOther(event.target.value);
              setError(null);
            }}
            error={error ?? undefined}
            required
          />
        )}
        <p className="flex items-start gap-3 rounded-xl bg-offwhite px-4 py-3 text-[0.9375rem] text-ink">
          <Eye
            aria-hidden="true"
            size={20}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-slate"
          />
          <span className={message ? undefined : 'text-slate'}>
            {message ? `${first} will see: “${message}”` : `${first} will see: your message`}
          </span>
        </p>
      </div>
    </Sheet>
  );
}
