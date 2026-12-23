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
  /** Optional screen-reader hint: how the group works (it is a radio group, not a tab list). */
  description?: string;
  fullWidth?: boolean;
  /**
   * `pill` (default): rounded segments on an off-white track (staff pages).
   * `tabs`: AU Native text tabs (handoff SPEC §4.8): 16px, 26px apart over a 1px rule; the chosen
   * one is AU Red 600 with a 2px AU Red underline; a count is slate 400.
   */
  variant?: 'pill' | 'tabs' | 'chips';
  className?: string;
}

/** Segmented control (Now / Next / Later, Front / Back) built on native radios (arrow keys work). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  description,
  fullWidth,
  variant = 'pill',
  className,
}: SegmentedProps<T>) {
  const name = useId();
  const descriptionId = description ? `${name}-description` : undefined;
  const tabs = variant === 'tabs';
  const chips = variant === 'chips';
  return (
    <fieldset
      aria-describedby={descriptionId}
      className={cn('min-w-0', fullWidth ? 'flex' : 'inline-flex', className)}
    >
      <legend className="sr-only">{label}</legend>
      {description && (
        <p id={descriptionId} className="sr-only">
          {description}
        </p>
      )}
      <div
        className={cn(
          tabs
            ? 'flex gap-[26px] border-b border-line'
            : chips
              ? 'flex gap-1 rounded-au border border-line bg-white p-1'
              : 'flex gap-1 rounded-xl bg-offwhite p-1',
          fullWidth && 'w-full',
        )}
      >
        {options.map((option) => {
          const Icon = option.icon;
          const selected = option.value === value;
          return (
            <label
              key={option.value}
              className={cn(
                'flex min-h-11 min-w-0 cursor-pointer items-center transition-colors',
                'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-blue',
                chips
                  ? cn(
                      'flex-1 justify-center gap-1 rounded-[4px] px-3 text-center text-[0.9375rem] leading-tight font-semibold',
                      selected ? 'bg-ink text-white' : 'text-slate hover:text-ink',
                    )
                  : tabs
                    ? cn(
                        // "Upcoming 2": one word space between label and count, as designed.
                        '-mb-px gap-1 rounded-au pt-2 pb-2.5 text-base whitespace-nowrap',
                        selected
                          ? 'font-semibold text-au-red shadow-[inset_0_-2px_0_var(--color-au-red)]'
                          : 'text-slate hover:text-ink',
                      )
                    : cn(
                        // Equal shares of the track; a long label wraps instead of pushing the page
                        // wider (320 px Today, 200% text; raters and #351, 22-23 Dec 2026).
                        'min-w-0 flex-1 basis-0 justify-center gap-1.5 rounded-lg px-2 text-center text-[0.9375rem] leading-tight font-semibold min-[360px]:px-3',
                        selected ? 'bg-white text-au-red shadow-sm' : 'text-slate hover:text-ink',
                      ),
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
              {Icon && (
                <Icon
                  aria-hidden="true"
                  size={18}
                  strokeWidth={2}
                  className={cn('shrink-0', !chips && !tabs && 'max-[359px]:hidden')}
                />
              )}
              {option.label}
              {option.count !== undefined &&
                (chips ? (
                  <>
                    {' '}
                    <span
                      className={cn(
                        'font-normal tabular-nums',
                        selected ? 'text-white/75' : 'text-slate',
                      )}
                    >
                      {option.count}
                    </span>
                  </>
                ) : tabs ? (
                  // The space keeps "Upcoming 2" two words for screen readers (flex drops it).
                  <>
                    {' '}
                    <span className="font-normal text-slate tabular-nums">{option.count}</span>
                  </>
                ) : (
                  <span className="rounded-full bg-offwhite px-1.5 text-sm tabular-nums">
                    {option.count}
                  </span>
                ))}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
