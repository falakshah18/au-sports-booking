import { type LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { cn } from '@/lib/cn';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
}

export interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Group name read by screen readers ("Show games for"). */
  label: string;
  fullWidth?: boolean;
  className?: string;
}

/** Segmented control (Now / Next / Later, Front / Back) built on native radios (arrow keys work). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  fullWidth,
  className,
}: SegmentedProps<T>) {
  const name = useId();
  return (
    <fieldset className={cn('min-w-0', fullWidth ? 'flex' : 'inline-flex', className)}>
      <legend className="sr-only">{label}</legend>
      <div className={cn('flex gap-1 rounded-xl bg-offwhite p-1', fullWidth && 'w-full')}>
        {options.map((option) => {
          const Icon = option.icon;
          const selected = option.value === value;
          return (
            <label
              key={option.value}
              className={cn(
                'flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-[0.9375rem] font-semibold whitespace-nowrap transition-colors',
                'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-blue',
                selected ? 'bg-white text-au-red shadow-sm' : 'text-slate hover:text-ink',
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={selected}
                onChange={() => onChange(option.value)}
                className="sr-only"
              />
              {Icon && <Icon aria-hidden="true" size={18} strokeWidth={2} />}
              {option.label}
              {option.count !== undefined && (
                <span className="rounded-full bg-offwhite px-1.5 text-sm tabular-nums">
                  {option.count}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
