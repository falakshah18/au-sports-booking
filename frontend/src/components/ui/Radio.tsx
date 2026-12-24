import { Check, type LucideIcon } from 'lucide-react';
import { createContext, use, useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** The group's error id, so each radio is marked invalid and described by it (WCAG 3.3.1). */
const RadioGroupErrorContext = createContext<string | undefined>(undefined);

/** `aria-invalid` / `aria-describedby` for a radio inside a group that may have an error. */
function useGroupError(describedBy: string | undefined) {
  const errorId = use(RadioGroupErrorContext);
  return {
    'aria-invalid': errorId ? (true as const) : undefined,
    'aria-describedby': [describedBy, errorId].filter(Boolean).join(' ') || undefined,
  };
}

export interface RadioProps extends Omit<ComponentProps<'input'>, 'type' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
}

/** Native radio with a 44px tap row. Group radios with the same `name` inside a RadioGroup. */
export function Radio({
  label,
  description,
  className,
  'aria-describedby': describedBy,
  ...props
}: RadioProps) {
  const groupError = useGroupError(describedBy);
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-start gap-3 py-2', className)}>
      <input
        type="radio"
        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-au-red"
        {...groupError}
        {...props}
      />
      <span className="min-w-0">
        <span className="block text-ink">{label}</span>
        {description && (
          <span className="mt-0.5 block text-[0.9375rem] text-slate">{description}</span>
        )}
      </span>
    </label>
  );
}

export interface RadioCardProps extends Omit<ComponentProps<'input'>, 'type' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  /** Extra content inside the card (e.g. "Can … / Can't …" lists on the role picker). */
  children?: ReactNode;
}

/** Large selectable card backed by a native radio (role picker, options with explanations). */
export function RadioCard({
  label,
  description,
  icon: Icon,
  children,
  className,
  'aria-describedby': describedBy,
  ...props
}: RadioCardProps) {
  const groupError = useGroupError(describedBy);
  return (
    <label
      className={cn(
        'group relative flex cursor-pointer gap-3 rounded-xl border border-control bg-white p-4 transition-colors',
        'hover:border-slate has-[:checked]:border-2 has-[:checked]:border-au-red has-[:checked]:bg-au-red-tint/50',
        'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue',
        'has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60',
        // High contrast drops the red fill: an outline in the system highlight colour says which.
        'forced-colors:has-[:checked]:outline-3 forced-colors:has-[:checked]:outline-[Highlight]',
        className,
      )}
    >
      <input type="radio" className="peer sr-only" {...groupError} {...props} />
      {Icon && (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gold-tint text-gold-dark">
          <Icon aria-hidden="true" size={22} strokeWidth={2} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-ink">{label}</span>
        {description && (
          <span className="mt-0.5 block text-[0.9375rem] text-slate">{description}</span>
        )}
        {children && <span className="mt-2 block text-[0.9375rem]">{children}</span>}
      </span>
      <span
        aria-hidden="true"
        className="flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-control text-white peer-checked:border-au-red peer-checked:bg-au-red"
      >
        {/* Drawn only when chosen: white on white was invisible, until Windows high contrast
            repainted it and showed a check on every card (raters, 22 Dec 2026). */}
        <Check size={14} strokeWidth={3} className="invisible group-has-[:checked]:visible" />
      </span>
    </label>
  );
}

export interface RadioGroupProps {
  legend: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  hideLegend?: boolean;
  className?: string;
  children: ReactNode;
}

/** Fieldset + legend wrapper for Radio / RadioCard groups. */
export function RadioGroup({
  legend,
  hint,
  error,
  hideLegend,
  className,
  children,
}: RadioGroupProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset
      className={cn('min-w-0', className)}
      aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
    >
      <legend className={cn('mb-1.5 font-semibold text-ink', hideLegend && 'sr-only')}>
        {legend}
      </legend>
      {hint && (
        <p id={hintId} className="mb-2 text-[0.9375rem] text-slate">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="mb-2 text-[0.9375rem] font-semibold text-danger">
          {error}
        </p>
      )}
      <RadioGroupErrorContext value={errorId}>
        <div className="grid gap-3">{children}</div>
      </RadioGroupErrorContext>
    </fieldset>
  );
}
