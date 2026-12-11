import { Check, type LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface RadioProps extends Omit<ComponentProps<'input'>, 'type' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
}

/** Native radio with a 44px tap row. Group radios with the same `name` inside a RadioGroup. */
export function Radio({ label, description, className, ...props }: RadioProps) {
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-start gap-3 py-2', className)}>
      <input
        type="radio"
        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-au-red"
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
  ...props
}: RadioCardProps) {
  return (
    <label
      className={cn(
        'group relative flex cursor-pointer gap-3 rounded-xl border border-line-strong bg-white p-4 transition-colors',
        'hover:border-slate has-[:checked]:border-2 has-[:checked]:border-au-red has-[:checked]:bg-au-red-tint/50',
        'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue',
        'has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60',
        className,
      )}
    >
      <input type="radio" className="peer sr-only" {...props} />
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
        className="flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-line-strong text-white peer-checked:border-au-red peer-checked:bg-au-red"
      >
        <Check size={14} strokeWidth={3} />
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
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={cn('mb-1.5 font-semibold text-ink', hideLegend && 'sr-only')}>
        {legend}
      </legend>
      {hint && <p className="mb-2 text-[0.9375rem] text-slate">{hint}</p>}
      {error && <p className="mb-2 text-[0.9375rem] font-semibold text-danger">{error}</p>}
      <div className="grid gap-3">{children}</div>
    </fieldset>
  );
}
