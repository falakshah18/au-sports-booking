import { CalendarCheck, Info, Lock } from 'lucide-react';
import { useId, useState } from 'react';
import { IconButton, Skeleton } from '@/components/ui';
import type { PublicSettings } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { quotaLine, type QuotaSummary } from './bookingUtils';

export interface QuotaCardProps {
  summary: QuotaSummary | null;
  /** "today" or "on Sat, 12 Dec". */
  when: string;
  loading?: boolean;
  settings?: PublicSettings;
  /** Desktop pill in the page header (SD01): no info button, the rules live in the rail. */
  compact?: boolean;
}

/** Daily quota in plain words (S05 / SD01): "You can book 2 more today". */
export function QuotaCard({ summary, when, loading, settings, compact = false }: QuotaCardProps) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();

  if (!summary) {
    if (!loading) return null;
    return (
      <div
        className={cn(
          'flex items-center gap-3 rounded-xl border border-line bg-white px-4',
          compact ? 'min-h-12 w-64' : 'mb-4 min-h-16',
        )}
      >
        <Skeleton className="h-5 w-full" />
      </div>
    );
  }

  const Icon = summary.usedUp ? Lock : CalendarCheck;
  const text = quotaLine(summary, when);

  return (
    <div
      className={cn(
        'rounded-xl border',
        summary.usedUp ? 'border-amber-line bg-amber-tint' : 'border-line bg-white',
        compact ? 'px-4 py-2.5' : 'mb-4 px-4 py-3',
      )}
    >
      <div className="flex items-center gap-3">
        <Icon
          aria-hidden="true"
          size={compact ? 20 : 24}
          strokeWidth={2}
          className={cn('shrink-0', summary.usedUp ? 'text-amber' : 'text-green')}
        />
        <p
          className={cn('flex-1 font-semibold text-ink', compact ? 'text-[0.9375rem]' : 'text-lg')}
        >
          {text}
        </p>
        {!compact && (
          <IconButton
            icon={Info}
            label="How daily bookings work"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((value) => !value)}
            className="-my-1 -mr-2"
          />
        )}
      </div>
      {!compact && open && (
        <ul
          id={detailsId}
          className="mt-2 ml-9 flex list-disc flex-col gap-1 pl-4 text-[0.9375rem] text-charcoal"
        >
          <li>
            Each spot you book counts as 1 booking
            {summary.scope === 'per_court' ? ' on that court' : ''}.
          </li>
          <li>Cancel in time and you get the booking back. A no-show still counts.</li>
          {settings?.max_courts_per_day ? (
            <li>You can play on up to {settings.max_courts_per_day} different courts a day.</li>
          ) : null}
        </ul>
      )}
    </div>
  );
}
