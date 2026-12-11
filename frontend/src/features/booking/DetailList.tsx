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
