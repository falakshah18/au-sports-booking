import { type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface StatTileProps {
  icon: LucideIcon;
  label: string;
  value: number;
  /** Plain-language subtitle ("playing right now"). */
  subtitle: string;
  className?: string;
}

/**
 * One number with a label and a plain-language subtitle (AD01 "Right now"). The tile spans three
 * rows of its list's grid (a subgrid), so the labels, numbers and subtitles of tiles side by side
 * share rows: a label that wraps no longer drops its number below the others (raters, 22 Dec).
 * Its own gap is 0: the list's row gap, which separates tiles one under another, is not put
 * between the tile's own rows (QA 25 Dec 2026, round 2).
 */
export function StatTile({ icon: Icon, label, value, subtitle, className }: StatTileProps) {
  return (
    <Card
      as="li"
      padding="md"
      // min-w-0 and break-words: never wider than its column, whatever the text size.
      className={cn(
        'row-span-3 grid min-w-0 grid-rows-subgrid content-start gap-0 break-words',
        className,
      )}
    >
      <p className="flex items-start gap-2 self-start text-[0.875rem] text-slate">
        <Icon aria-hidden="true" size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
        {label}
      </p>
      <p className="mt-2 self-end font-display text-[2.25rem] leading-none text-ink tabular-nums">
        {value}
      </p>
      <p className="mt-1.5 text-[0.84375rem] text-slate">{subtitle}</p>
    </Card>
  );
}
