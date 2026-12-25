import { CalendarDays } from 'lucide-react';
import { useEffect, useRef, type RefObject } from 'react';
import { Button, Input } from '@/components/ui';
import type { AdminStudent } from '@/lib/api/types';
import { formatShortDate } from '@/lib/time';
import { focusWasLost, NATIVE_FIELD_FOCUS } from './focus';
import { latestVerifiedUntil, renewalLabel } from './verificationModel';

export interface ExpiryLineProps {
  student: AdminStudent;
  /** The date the approver picked (overrides the suggestion), or null. */
  value: string | null;
  onChange: (value: string | null) => void;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  error?: string | null;
  /** Today (IST, server clock): the earliest date to offer (the latest is 60 months on) and the start
   * of the renewal period. */
  minDate?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}

/**
 * "If approved, access lasts until 13 Jun 2027 (6 months from today)" + Change (AD03).
 * Everyone renews after `verification_validity_months` (ADR-012); the approver may pick another day.
 */
export function ExpiryLine({
  student,
  value,
  onChange,
  editing,
  onEdit,
  error,
  minDate,
  inputRef,
}: ExpiryLineProps) {
  const suggested = student.proposed_verified_until;
  const chosen = value ?? suggested;
  // "Change" goes away when tapped (review of #354, round 3): focus moves into the field it opens.
  const ownRef = useRef<HTMLInputElement>(null);
  const fieldRef = inputRef ?? ownRef;
  const focusField = useRef(false);
  useEffect(() => {
    if (!editing || !focusField.current) return;
    focusField.current = false;
    if (focusWasLost()) fieldRef.current?.focus();
  }, [editing, fieldRef]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.9375rem] text-charcoal">
        <CalendarDays
          aria-hidden="true"
          size={18}
          strokeWidth={2}
          className="shrink-0 text-slate"
        />
        <span>If approved, access lasts until</span>
        <strong className="text-ink">{formatShortDate(chosen)}</strong>
        <span className="text-slate">
          ({value ? 'you picked this' : renewalLabel(suggested, minDate)})
        </span>
        {!editing && (
          // -mr-4: the ghost padding, so "Change" ends on the content edge (raters, 22 Dec 2026).
          <Button
            variant="ghost"
            size="sm"
            className="-mr-4 ml-auto"
            onClick={() => {
              focusField.current = true;
              onEdit(true);
            }}
          >
            Change
          </Button>
        )}
      </div>
      {editing && (
        <Input
          ref={fieldRef}
          type="date"
          className={NATIVE_FIELD_FOCUS}
          label="Access lasts until"
          hint="Everyone renews their ID check after this. Pick a different last day only if this student needs one."
          value={chosen}
          min={minDate}
          max={latestVerifiedUntil(minDate)}
          error={error ?? undefined}
          onChange={(event) => onChange(event.target.value || null)}
          wrapperClassName="max-w-xs"
        />
      )}
    </div>
  );
}
