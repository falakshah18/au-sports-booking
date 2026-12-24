import { Minus, Plus } from 'lucide-react';
import { useId } from 'react';
import { cn } from '@/lib/cn';
import { IconButton } from './IconButton';

export interface StepperProps {
  value: number;
  onChange: (value: number) => void;
  /** Plain-text label (also used to name the +/− buttons). */
  label: string;
  hideLabel?: boolean;
  min?: number;
  max?: number;
  step?: number;
  /** e.g. `(v) => \`${v} mins\`` */
  formatValue?: (value: number) => string;
  disabled?: boolean;
  className?: string;
}

// At a limit a button is aria-disabled, not disabled: a disabled button loses the keyboard focus
// on it, which then falls to <body> (review of #354, round 3). It keeps the disabled look.
const unavailable = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-40';

/**
 * − value + control for small numbers (court capacity, minutes, daily limit). At the minimum or
 * maximum (or while `disabled`) a button stays focusable, is announced as unavailable and does
 * nothing when pressed.
 */
export function Stepper({
  value,
  onChange,
  label,
  hideLabel,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  formatValue = String,
  disabled,
  className,
}: StepperProps) {
  const labelId = useId();
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const atMin = disabled || value <= min;
  const atMax = disabled || value >= max;
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
    >
      <span
        id={labelId}
        className={cn('font-semibold wrap-anywhere text-ink', hideLabel && 'sr-only')}
      >
        {label}
      </span>
      <div className="inline-flex w-fit items-center rounded-lg border border-control bg-white">
        <IconButton
          icon={Minus}
          label={`Decrease ${label}`}
          aria-disabled={atMin}
          className={unavailable}
          onClick={() => {
            if (!atMin) onChange(clamp(value - step));
          }}
        />
        <output
          aria-live="polite"
          className="min-w-16 px-2 text-center text-lg font-semibold tabular-nums"
        >
          {formatValue(value)}
        </output>
        <IconButton
          icon={Plus}
          label={`Increase ${label}`}
          aria-disabled={atMax}
          className={unavailable}
          onClick={() => {
            if (!atMax) onChange(clamp(value + step));
          }}
        />
      </div>
    </div>
  );
}
