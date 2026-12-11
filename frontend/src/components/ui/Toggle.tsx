import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** Visually hide the label (still announced). */
  hideLabel?: boolean;
  /** Words for the two states, written after the switch (e.g. "Open" / "Closed"). Default "On" / "Off" before it. */
  stateLabels?: { on: string; off: string };
  className?: string;
}

/** On/off switch (role="switch"). The state is also written as text ("On"/"Off"). */
export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
  hideLabel,
  stateLabels,
  className,
}: ToggleProps) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className={cn('flex min-h-11 items-center justify-between gap-4', className)}>
      <div className={cn('min-w-0', hideLabel && 'sr-only')}>
        <span id={labelId} className="block font-semibold text-ink">
          {label}
        </span>
        {description && (
          <span id={descriptionId} className="block text-[0.9375rem] text-slate">
            {description}
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="group inline-flex min-h-11 shrink-0 items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {!stateLabels && (
          <span aria-hidden="true" className="w-7 text-right text-sm font-semibold text-slate">
            {checked ? 'On' : 'Off'}
          </span>
        )}
        <span
          aria-hidden="true"
          className={cn(
            'relative inline-flex h-7 w-12 items-center rounded-full transition-colors',
            checked ? 'bg-green' : 'bg-line-strong',
          )}
        >
          <span
            className={cn(
              'inline-block size-5 rounded-full bg-white shadow transition-transform',
              checked ? 'translate-x-6' : 'translate-x-1',
            )}
          />
        </span>
        {stateLabels && (
          <span aria-hidden="true" className="min-w-14 text-left font-semibold text-ink">
            {checked ? stateLabels.on : stateLabels.off}
          </span>
        )}
      </button>
    </div>
  );
}
