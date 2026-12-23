import { type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface DetailRow {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
}

export interface DetailListProps {
  rows: DetailRow[];
  /** Off-white box (confirm sheet S06/SD02); plain rows otherwise (cards S07/S09). */
  tinted?: boolean;
  className?: string;
}

/** "Court · Badminton · Court 1 / Time · Today, 2:00 – 3:00 PM / Players · 2 of 4 booked". */
export function DetailList({ rows, tinted = false, className }: DetailListProps) {
  return (
    <dl
      className={cn(
        'flex flex-col gap-3 text-[0.9375rem] md:text-base',
        tinted && 'rounded-xl bg-offwhite p-4',
        className,
      )}
    >
      {rows.map(({ icon: Icon, label, value }) => (
        <div key={label} className="flex items-start gap-3">
          <dt className="flex shrink-0 items-center gap-2.5 text-slate">
            <Icon aria-hidden="true" size={20} strokeWidth={2} />
            {label}
          </dt>
          <dd className="ml-auto min-w-0 text-right font-semibold text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface DetailRowsItem {
  /** "Sport", "Court"… shown in small caps. Also the row's React key. */
  label: string;
  value: ReactNode;
  /** A "Change" link-button at the end of the row (confirm sheet). */
  onChange?: () => void;
}

export interface DetailRowsProps {
  rows: DetailRowsItem[];
  /** Label column: 96px in the confirm sheet, 76px on "You're in!" (SPEC §4.6, §4.7). */
  labelWidth?: 'wide' | 'narrow';
  className?: string;
}

/**
 * AU Native detail rows (`dl.rows` in the prototype): an ink top rule, then one grid row per
 * detail (label · value · Change) with a hairline under each. The Change link-button sits inside
 * the `<dd>` (a `<dl>` row may only hold dt and dd) and is named "Change sport".
 */
export function DetailRows({ rows, labelWidth = 'wide', className }: DetailRowsProps) {
  return (
    <dl className={cn('border-t border-line', className)}>
      {rows.map(({ label, value, onChange }) => (
        <div
          key={label}
          className={cn(
            'grid items-baseline gap-2.5 border-b border-line',
            labelWidth === 'wide'
              ? 'grid-cols-[96px_minmax(0,1fr)] py-3'
              : 'grid-cols-[76px_minmax(0,1fr)] py-[11px]',
          )}
        >
          <dt className="text-[0.875rem] text-slate">{label}</dt>
          {/* "Change" drops under the value when both don't fit (320px at 130% text) instead of
              breaking "Badminton" mid-word (visual check, 23 Dec 2026). */}
          <dd className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
            <span className="min-w-0 text-[0.9375rem] font-semibold break-words text-ink">
              {value}
            </span>
            {onChange && (
              <button
                type="button"
                onClick={onChange}
                // Read as "Change sport": the visible word starts the name (WCAG 2.5.3).
                aria-label={`Change ${label.toLowerCase()}`}
                // The visible link is 14px; the ::after box makes the target 44px tall.
                className="relative ml-auto shrink-0 rounded-md text-[0.875rem] font-semibold text-au-red after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:underline"
              >
                Change
              </button>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
