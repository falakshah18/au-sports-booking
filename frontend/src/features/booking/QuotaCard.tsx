import { Skeleton } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { QuotaSummary } from './bookingUtils';

export interface QuotaLineProps {
  summary: QuotaSummary | null;
  /** "today" or "on Sat, 12 Dec". */
  when: string;
  loading?: boolean;
  className?: string;
}

/**
 * The daily quota as one line at the top right of Book a court: "**2** left today" (per sport) or
 * "**Once** per court today" (per court). At zero it reads "Limit reached for today" in amber; the
 * board still shows. Replaces the old quota card on every screen size (the rules live on Profile).
 */
export function QuotaLine({ summary, when, loading, className }: QuotaLineProps) {
  if (!summary) {
    return loading ? <Skeleton className={cn('h-4 w-40 rounded-au', className)} /> : null;
  }
  if (summary.usedUp) {
    return (
      <p className={cn('text-[0.875rem] font-semibold text-amber', className)}>
        Limit reached {when === 'today' ? 'for today' : when}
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
          <b className="font-semibold text-ink">{summary.remaining}</b> left {when}
        </>
      )}
    </p>
  );
}
