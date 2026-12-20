import { type LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ChipProps extends Omit<ComponentProps<'button'>, 'children'> {
  /** Selected chips get aria-pressed="true" and the AU red fill. */
  selected?: boolean;
  /** Optional count shown after the label (e.g. "IDs 7"). */
  count?: number;
  icon?: LucideIcon;
  /**
   * 'native' is the AU Native sport chip (handoff SPEC §4.2): 2px corners, a leading mark,
   * selected = AU Red border and text (never filled). Staff filter chips keep 'default'.
   */
  variant?: 'default' | 'native';
  /** Decorative leading graphic for the native chip (a SportMark). */
  mark?: ReactNode;
  children: ReactNode;
}

/** Toggle chip for filters and the sport picker ("Badminton", "Table tennis"). */
export function Chip({
  selected = false,
  count,
  icon: Icon,
  variant = 'default',
  mark,
  className,
  type = 'button',
  children,
  ...props
}: ChipProps) {
  if (variant === 'native') {
    return (
      <button
        type={type}
        aria-pressed={selected}
        className={cn(
          'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-au border bg-white py-0 pr-[13px] pl-2 text-[0.9375rem] transition-colors',
          selected
            ? 'border-au-red font-semibold text-au-red shadow-[inset_0_0_0_0.5px_var(--color-au-red)]'
            : 'border-line font-medium text-ink hover:border-au-red hover:text-au-red',
          className,
        )}
        {...props}
      >
        {mark}
        <span>{children}</span>
      </button>
    );
  }
  return (
    <button
      type={type}
      aria-pressed={selected}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-[0.9375rem] font-semibold transition-colors',
        selected
          ? 'border-au-red bg-au-red text-white'
          : 'border-control bg-white text-ink hover:border-au-red hover:text-au-red',
        className,
      )}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" size={18} strokeWidth={2} />}
      <span>{children}</span>
      {count !== undefined && (
        <span
          className={cn(
            'min-w-6 rounded-full px-1.5 text-center text-sm tabular-nums',
            selected ? 'bg-white/20 text-white' : 'bg-offwhite text-slate',
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}
