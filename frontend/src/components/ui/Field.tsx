import { ChevronDown, CircleAlert } from 'lucide-react';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  required?: boolean;
}

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** Error text; also sets aria-invalid on the control. */
  error?: ReactNode;
  required?: boolean;
  /** Visually hide the label (it is still read by screen readers). */
  hideLabel?: boolean;
  id?: string;
  className?: string;
  /** Render prop receiving the ids/aria props to spread on the control. */
  children: (control: FieldControlProps) => ReactNode;
}

/** Label + hint + error wrapper for any control. Input/Select/Textarea use it internally. */
export function Field({
  label,
  hint,
  error,
  required,
  hideLabel,
  id,
  className,
  children,
}: FieldProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={controlId} className={cn('font-semibold text-ink', hideLabel && 'sr-only')}>
        {label}
        {/* A real space (not a margin): screen readers say "Note (optional)", not "Note(optional)". */}
        {required === false && (
          <>
            {' '}
            <span className="font-normal text-slate">(optional)</span>
          </>
        )}
      </label>
      {hint && (
        <p id={hintId} className="-mt-0.5 text-[0.9375rem] text-slate">
          {hint}
        </p>
      )}
      {error && (
        // role="alert": the error is announced when it appears, even when the form doesn't move
        // focus to this field (WCAG 3.3.1, 4.1.3); it is also in the control's description.
        <p
          id={errorId}
          role="alert"
          // items-start: a two-line error keeps its icon beside the first line (raters, 22 Dec 2026).
          className="flex items-start gap-1.5 text-[0.9375rem] font-semibold text-danger"
        >
          <CircleAlert aria-hidden="true" size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {error}
        </p>
      )}
      {children({
        id: controlId,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        required: required || undefined,
      })}
    </div>
  );
}

export const controlClasses =
  'block w-full min-w-0 max-w-full rounded-au border border-control bg-white px-3.5 text-base text-ink ' +
  'placeholder:text-slate hover:border-slate disabled:cursor-not-allowed disabled:bg-offwhite disabled:text-slate ' +
  'aria-invalid:border-2 aria-invalid:border-danger';

type FieldPassThrough = Pick<FieldProps, 'label' | 'hint' | 'error' | 'hideLabel'>;

export interface InputProps extends FieldPassThrough, Omit<ComponentProps<'input'>, 'children'> {
  /** Class for the outer field wrapper. */
  wrapperClassName?: string;
}

export function Input({
  label,
  hint,
  error,
  hideLabel,
  id,
  required,
  wrapperClassName,
  className,
  ...props
}: InputProps) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      hideLabel={hideLabel}
      id={id}
      required={required}
      className={wrapperClassName}
    >
      {(control) => (
        <input className={cn(controlClasses, 'min-h-12', className)} {...control} {...props} />
      )}
    </Field>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends FieldPassThrough, Omit<ComponentProps<'select'>, 'children'> {
  options?: SelectOption[];
  /** First, empty option ("Choose one"). */
  placeholder?: string;
  children?: ReactNode;
  wrapperClassName?: string;
}

export function Select({
  label,
  hint,
  error,
  hideLabel,
  id,
  required,
  options,
  placeholder,
  wrapperClassName,
  className,
  children,
  ...props
}: SelectProps) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      hideLabel={hideLabel}
      id={id}
      required={required}
      className={wrapperClassName}
    >
      {(control) => (
        <div className="relative">
          <select
            className={cn(controlClasses, 'min-h-12 appearance-none pr-10', className)}
            {...control}
            {...props}
          >
            {placeholder !== undefined && (
              <option value="" disabled={required}>
                {placeholder}
              </option>
            )}
            {options?.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
            {children}
          </select>
          <ChevronDown
            aria-hidden="true"
            size={20}
            strokeWidth={2}
            className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate"
          />
        </div>
      )}
    </Field>
  );
}

export interface TextareaProps
  extends FieldPassThrough, Omit<ComponentProps<'textarea'>, 'children'> {
  wrapperClassName?: string;
}

export function Textarea({
  label,
  hint,
  error,
  hideLabel,
  id,
  required,
  wrapperClassName,
  className,
  rows = 3,
  ...props
}: TextareaProps) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      hideLabel={hideLabel}
      id={id}
      required={required}
      className={wrapperClassName}
    >
      {(control) => (
        <textarea
          rows={rows}
          className={cn(controlClasses, 'py-3', className)}
          {...control}
          {...props}
        />
      )}
    </Field>
  );
}
