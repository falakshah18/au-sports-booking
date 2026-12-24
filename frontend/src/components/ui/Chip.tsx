import { type LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ChipProps extends Omit<ComponentProps<'button'>, 'children'> {
  /** Selected chips get aria-pressed="true" and the ink fill (like the selected day). */
  selected?: boolean;
  /** Optional count shown after the label (e.g. "IDs 7"). */
  count?: number;
  icon?: LucideIcon;
  children: ReactNode;
}

/** Toggle filter chip ("All sports", "Badminton", "Waiting 7"): white, the selected one ink. */
export function Chip({
  selected = false,
  count,
  icon: Icon,
  className,
  type = 'button',
  children,
  ...props
}: ChipProps) {
  return (
    <button
      type={type}
      aria-pressed={selected}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-au border px-3.5 text-[0.9375rem] transition-colors',
        selected
          ? // forced-colors: the ink fill is dropped in high contrast; a thick Highlight border stays.
            'border-ink bg-ink font-semibold text-white forced-colors:border-[3px] forced-colors:border-[Highlight]'
          : 'border-line bg-white font-medium text-ink hover:border-ink',
        className,
      )}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" size={17} strokeWidth={1.75} />}
      <span>{children}</span>
      {/* The space keeps "Waiting 7" two words for screen readers (flex drops it on screen). */}
      {count !== undefined && ' '}
      {count !== undefined && (
        <span
          className={cn(
            'min-w-6 rounded-au px-1.5 text-center text-[0.8125rem] tabular-nums',
            selected ? 'bg-white/15 text-white' : 'bg-paper text-slate',
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}
