import { type ComponentProps } from 'react';
import type { SlotState } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { SLOT_STYLES, slotAccessibleName, slotStatus } from './slotStatus';

export interface SlotButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  /** Server state from `GET /slots`. */
  state: SlotState;
  /** Tapped, confirm pending (only applies to open). */
  selected?: boolean;
  /** Visible time label, e.g. "2:00 PM" (use `formatTime(slot.start)`). */
  time: string;
  blockReason?: string | null;
  /** Extra words for screen readers, e.g. the court name ("Court 1"). */
  contextLabel?: string;
  /** Hide the time line (when a column header already shows it). */
  hideTime?: boolean;
}

/**
 * One time slot in the student grid. States: open · full · mine · blocked · limit · past
 * (+ `selected`). Always words + an icon. Non-bookable states are disabled; "mine" stays
 * clickable so the student can open their booking.
 */
export function SlotButton({
  state,
  selected = false,
  time,
  blockReason,
  contextLabel,
  hideTime = false,
  className,
  type = 'button',
  ...props
}: SlotButtonProps) {
  const status = slotStatus({ state, selected, blockReason });
  const Icon = status.icon;

  return (
    <button
      type={type}
      disabled={!status.actionable}
      aria-pressed={status.actionable && state !== 'mine' ? selected : undefined}
      aria-label={slotAccessibleName(time, status, contextLabel)}
      data-state={status.display}
      className={cn(
        'flex min-h-14 w-full flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors',
        'disabled:cursor-not-allowed',
        SLOT_STYLES[status.display],
        className,
      )}
      {...props}
    >
      {!hideTime && (
        <span className="text-[0.9375rem] leading-tight font-bold tabular-nums">{time}</span>
      )}
      <span
        data-status
        className="flex max-w-full items-center gap-1.5 text-sm leading-tight font-semibold"
      >
        <Icon aria-hidden="true" size={15} strokeWidth={2} className="shrink-0" />
        <span className="truncate">{status.text}</span>
      </span>
    </button>
  );
}
