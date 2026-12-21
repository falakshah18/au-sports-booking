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
  /**
   * `time` (default): the time over the state, centred (the desktop board).
   * `court`: AU Native court cell inside an open hour (SPEC §4.5): the court name over the state,
   * left-aligned, 48px. The hour is the row above, so the time is not drawn.
   */
  variant?: 'time' | 'court';
}

/**
 * One time slot in the student grid. States: open · full · mine · blocked · limit · past
 * (+ `selected`). Always words; the selected cell adds a check. Non-bookable states (and
 * `disabled`, the read-only grid) are `aria-disabled`, not `disabled`: they stay in the tab order
 * so keyboard and screen reader users can reach them and hear why ("Booked", "Closed"), and
 * clicks do nothing (#92). "mine" stays clickable so the student can open their booking.
 */
export function SlotButton({
  state,
  selected = false,
  time,
  blockReason,
  contextLabel,
  hideTime = false,
  variant = 'time',
  className,
  type = 'button',
  disabled = false,
  onClick,
  ...props
}: SlotButtonProps) {
  const status = slotStatus({ state, selected, blockReason });
  const Icon = status.icon;
  const inactive = disabled || !status.actionable;
  const strong =
    status.display === 'open' || status.display === 'selected' || status.display === 'mine';
  const court = variant === 'court';

  return (
    <button
      type={type}
      aria-disabled={inactive || undefined}
      aria-pressed={!inactive && state !== 'mine' ? selected : undefined}
      aria-label={slotAccessibleName(time, status, contextLabel, variant)}
      data-state={status.display}
      className={cn(
        'flex w-full border transition-colors',
        court
          ? 'min-h-12 flex-col items-start justify-center rounded-au px-3 py-1 text-left'
          : 'min-h-11 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1 text-center',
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
      {/* Court cell: the court name over the state, in the accessible name in the same order
          ("4:00 PM, Court 1, Free, …"), so the visible words are one phrase of it (WCAG 2.5.3). */}
      {court && contextLabel && (
        <>
          <span
            aria-hidden="true"
            className={cn(
              'max-w-full truncate text-[0.9375rem] leading-tight font-semibold',
              status.display === 'open' && 'text-ink',
            )}
          >
            {contextLabel}
          </span>{' '}
        </>
      )}
      {/* The space keeps "4:00 PM" and "Free" apart in the text a speech user reads (WCAG 2.5.3);
          a flex container does not draw it. */}
      {!court && !hideTime && (
        <>
          <span className="text-[0.9375rem] leading-tight font-semibold tabular-nums">
            {time}
          </span>{' '}
        </>
      )}
      <span
        data-status
        className={cn(
          'flex max-w-full items-center gap-1 leading-tight',
          'text-[0.8125rem]',
          strong ? 'font-semibold' : 'font-normal',
        )}
      >
        {status.display === 'selected' && (
          <Icon aria-hidden="true" size={15} strokeWidth={2.2} className="shrink-0" />
        )}
        {/* Court cells truncate (the name is in the accessible name); board cells are narrow, so
            "Closed · Inter-college practice" takes two lines there instead of an ellipsis. */}
        <span className={court ? 'truncate' : 'line-clamp-2 break-words whitespace-pre-line'}>
          {court ? status.text : status.text.replace(' · ', '\n')}
        </span>
      </span>
    </button>
  );
}
