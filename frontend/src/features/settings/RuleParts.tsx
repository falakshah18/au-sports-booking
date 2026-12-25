import { ChevronDown, CircleAlert } from 'lucide-react';
import { createContext, use, useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** Ids of the sentence's error and help text, so each pill is described by them (WCAG 1.3.1). */
const SentenceContext = createContext<{ errorId?: string; helpId?: string }>({});

/** `aria-describedby` for a pill: the help always, the error only when the pill is invalid. */
function useDescribedBy(invalid?: boolean): string | undefined {
  const { errorId, helpId } = use(SentenceContext);
  return [invalid ? errorId : undefined, helpId].filter(Boolean).join(' ') || undefined;
}

const pill =
  'min-h-11 rounded-au border bg-white font-semibold text-ink hover:border-slate ' +
  'aria-invalid:border-2 aria-invalid:border-danger';

export interface PillOption {
  value: string;
  label: string;
}

/** `<ValuePill>`: the value inside a rule sentence, as a native select. */
export function PillSelect({
  label,
  value,
  options,
  onChange,
  changed = false,
}: {
  /** Accessible name — the sentence the pill sits in. */
  label: string;
  value: string;
  options: readonly PillOption[];
  onChange: (value: string) => void;
  changed?: boolean;
}) {
  const describedBy = useDescribedBy();
  return (
    <span className="relative inline-flex min-w-0 max-w-full">
      <select
        aria-label={label}
        aria-describedby={describedBy}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          pill,
          // pr-10: Firefox sizes a select from its regular-weight options, so the semibold value
          // was cut under the chevron ("any number o"; raters, 22 Dec 2026).
          'min-w-0 max-w-full appearance-none border-control py-1.5 pr-10 pl-3',
          changed && 'ring-2 ring-gold ring-offset-1',
        )}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        size={18}
        strokeWidth={2}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate"
      />
    </span>
  );
}

/** A time value inside a rule sentence ("Courts are open from [8:00 AM]"). */
export function PillTime({
  label,
  value,
  onChange,
  invalid,
  changed,
  step = 900,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  changed?: boolean;
  step?: number;
}) {
  const describedBy = useDescribedBy(invalid);
  return (
    <input
      type="time"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      value={value}
      step={step}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        pill,
        'min-w-0 max-w-full border-control px-3 py-1.5',
        // `:focus-within`: on the AM/PM part Chromium matches neither `:focus` nor
        // `:focus-visible` on the field, so it had no ring there (QA 25 Dec 2026, F-10).
        'focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-blue focus-within:outline-solid',
        changed && 'ring-2 ring-gold ring-offset-1',
      )}
    />
  );
}

/**
 * A whole number inside a rule sentence ("Approved access renews every [6] months"). The text is
 * kept as typed; the page decides whether it is valid and shows the error under the sentence.
 */
export function PillNumber({
  label,
  value,
  onChange,
  min,
  max,
  invalid,
  changed,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  invalid?: boolean;
  changed?: boolean;
}) {
  const describedBy = useDescribedBy(invalid);
  return (
    <input
      type="number"
      inputMode="numeric"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      value={value}
      min={min}
      max={max}
      step={1}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        pill,
        'w-20 min-w-0 max-w-full border-control px-3 py-1.5 tabular-nums',
        changed && 'ring-2 ring-gold ring-offset-1',
      )}
    />
  );
}

/** One rule as a sentence: words and pills flow together; help text and errors below. */
export function RuleSentence({
  children,
  help,
  error,
}: {
  children: ReactNode;
  help?: ReactNode;
  error?: string;
}) {
  const id = useId();
  const errorId = error ? `${id}-error` : undefined;
  const helpId = help ? `${id}-help` : undefined;
  return (
    <div className="min-w-0 border-t border-line py-4 first:border-t-0 first:pt-1">
      <SentenceContext value={{ errorId, helpId }}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 text-[1.0625rem] text-ink">
          {children}
        </div>
      </SentenceContext>
      {error && (
        <p
          id={errorId}
          className="mt-2 flex items-start gap-1.5 text-[0.9375rem] font-semibold text-danger"
        >
          <CircleAlert aria-hidden="true" size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {error}
        </p>
      )}
      {help && (
        <p id={helpId} className="mt-1.5 text-[0.9375rem] text-slate">
          {help}
        </p>
      )}
    </div>
  );
}
