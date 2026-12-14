import { useId, type ComponentProps, type ReactNode } from 'react';

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
}

/**
 * Native checkbox with a 44px tap row (the whole label is clickable, so `description` is part of
 * its name). The error is added to the box's own `aria-describedby` and announced when it appears
 * (WCAG 3.3.1, 4.1.3).
 */
export function Checkbox({
  label,
  description,
  error,
  className,
  id,
  'aria-describedby': describedBy,
  ...props
}: CheckboxProps) {
  const autoId = useId();
  const errorId = error ? `${autoId}-error` : undefined;
  const allDescribedBy = [describedBy, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className}>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
        <input
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={allDescribedBy}
          className="mt-0.5 size-5 shrink-0 cursor-pointer accent-au-red"
          {...props}
        />
        <span className="min-w-0">
          <span className="block text-ink">{label}</span>
          {description && (
            <span className="mt-0.5 block text-[0.9375rem] text-slate">
              {description}
            </span>
          )}
        </span>
      </label>
      {error && (
        <p id={errorId} role="alert" className="pl-8 text-[0.9375rem] font-semibold text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
