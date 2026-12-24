import { Skeleton } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { QuotaSummary } from './bookingUtils';

export interface QuotaLineProps {
  summary: QuotaSummary | null;
  /** "today" or "on Sat, 12 Dec". */
  when: string;
  /** The sport on screen: the limit is per sport, so the line names it. */
  sportName?: string;
  loading?: boolean;
  className?: string;
}

/**
 * The daily quota directly below the Book a court title: "**2** Badminton bookings left today"
 * (per sport; the sport is named since 23 Dec 2026, raters read "1 left today" as the whole day's
 * limit) or "**Once** per court today" (per court). At zero it reads "Badminton: limit reached
 * for today" in amber; the board still shows. The rules live on Profile. It stays below the title
 * on every screen width (24 Dec 2026).
 */
export function QuotaLine({ summary, when, sportName, loading, className }: QuotaLineProps) {
  if (!summary) {
    return loading ? <Skeleton className={cn('h-4 w-40 rounded-au', className)} /> : null;
  }
  if (summary.usedUp) {
    return (
      <p className={cn('text-[0.875rem] font-semibold text-amber', className)}>
        {sportName ? `${sportName}: limit` : 'Limit'} reached{' '}
        {when === 'today' ? 'for today' : when}
      </p>
    );
  }
  return (
    <p className={cn('text-[0.875rem] text-slate', className)}>
      {summary.scope === 'per_court' ? (
        <>
          <b className="font-semibold text-ink">
            {summary.limit === 1 ? 'Once' : `${summary.limit} times`}
          </b>{' '}
          per court {when}
        </>
      ) : (
        <>
          <b className="font-semibold text-ink">{summary.remaining}</b>{' '}
          {sportName ? `${sportName} ` : ''}
          {summary.remaining === 1 ? 'booking' : 'bookings'} left {when}
        </>
      )}
    </p>
  );
}
