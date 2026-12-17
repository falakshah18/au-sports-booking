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
 * (+ `selected`). Always words + an icon. Non-bookable states (and `disabled`, the read-only
 * grid) are `aria-disabled`, not `disabled`: they stay in the tab order so keyboard and screen
 * reader users can reach them and hear why ("Booked", "Closed"), and clicks do nothing (#92).
 * "mine" stays clickable so the student can open their booking.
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
  disabled = false,
  onClick,
  ...props
}: SlotButtonProps) {
  const status = slotStatus({ state, selected, blockReason });
  const Icon = status.icon;
  const inactive = disabled || !status.actionable;

  return (
    <button
      type={type}
      aria-disabled={inactive || undefined}
      aria-pressed={!inactive && state !== 'mine' ? selected : undefined}
      aria-label={slotAccessibleName(time, status, contextLabel)}
      data-state={status.display}
      className={cn(
        'flex min-h-14 w-full flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors',
        'aria-disabled:cursor-not-allowed',
        SLOT_STYLES[status.display],
        className,
      )}
      onClick={(event) => {
        if (inactive) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      {...props}
    >
      {/* The space keeps "4:00 PM" and "Free" apart in the text a speech user reads (WCAG 2.5.3);
          a flex container does not draw it. */}
      {!hideTime && (
        <>
          <span className="text-[0.9375rem] leading-tight font-bold tabular-nums">{time}</span>{' '}
        </>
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
