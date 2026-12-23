import { ChevronDown, CircleAlert } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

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
  return (
    <span className="relative inline-flex min-w-0 max-w-full">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          pill,
          'min-w-0 max-w-full appearance-none border-control py-1.5 pr-9 pl-3',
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
  return (
    <input
      type="time"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={value}
      step={step}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        pill,
        'min-w-0 max-w-full border-control px-3 py-1.5',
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
  return (
    <input
      type="number"
      inputMode="numeric"
      aria-label={label}
      aria-invalid={invalid || undefined}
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
  return (
    <div className="min-w-0 border-t border-line py-4 first:border-t-0 first:pt-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 text-[1.0625rem] text-ink">
        {children}
      </div>
      {error && (
        <p className="mt-2 flex items-center gap-1.5 text-[0.9375rem] font-semibold text-danger">
          <CircleAlert aria-hidden="true" size={16} strokeWidth={2} />
          {error}
        </p>
      )}
      {help && <p className="mt-1.5 text-[0.9375rem] text-slate">{help}</p>}
    </div>
  );
}
