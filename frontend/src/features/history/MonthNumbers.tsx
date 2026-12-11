import { Banner, Card, Skeleton } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { useAnalytics } from './queries';

function hourLabel(hour: number) {
  const fmt = (h: number) => `${h % 12 || 12}${h < 12 || h === 24 ? ' AM' : ' PM'}`;
  return `${fmt(hour).replace(/ (AM|PM)$/, '')}–${fmt(hour + 1)}`;
}

function Tile({ value, label, sub }: { value: string; label: string; sub: string }) {
  return (
    <Card padding="md">
      <p className="text-[0.9375rem] font-semibold text-slate">{label}</p>
      <p className="mt-1 text-3xl font-bold text-ink tabular-nums">{value}</p>
      <p className="mt-1 text-[0.9375rem] text-slate">{sub}</p>
    </Card>
  );
}

/** "This month in numbers": headline tiles + court use (values written out; the bars only echo them). */
export function MonthNumbers({
  from,
  to,
  monthName,
}: {
  from: string;
  to: string;
  monthName: string;
}) {
  const analytics = useAnalytics({ from_date: from, to_date: to });

  if (analytics.isPending) return <Skeleton className="h-40 rounded-xl" />;
  if (analytics.error) return <Banner tone="danger" text={getErrorMessage(analytics.error)} />;

  const data = analytics.data;
  const bookings = data.monthly_totals.reduce((sum, m) => sum + m.bookings, 0);
  const noShows = data.monthly_totals.reduce((sum, m) => sum + m.no_shows, 0);
  const players = data.active_users_per_month.reduce((sum, m) => Math.max(sum, m.users), 0);
  const busiest = [...data.by_hour].sort((a, b) => b.bookings - a.bookings)[0];
  const courts = [...data.by_court].sort((a, b) => b.utilization_pct - a.utilization_pct);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile value={String(bookings)} label="Bookings" sub={`Spots booked in ${monthName}`} />
        <Tile
          value={String(noShows)}
          label="No-shows"
          sub={bookings ? `${Math.round((noShows / bookings) * 100)}% of bookings` : 'None yet'}
        />
        <Tile
          value={String(players)}
          label="Students who booked"
          sub="Different students this month"
        />
        <Tile
          value={busiest ? hourLabel(busiest.hour) : '—'}
          label="Busiest time"
          sub={busiest ? `${busiest.bookings} bookings started then` : 'No bookings yet'}
        />
      </div>
      {courts.length > 0 && (
        <Card as="section" padding="md" aria-labelledby="court-use">
          <h3 id="court-use" className="font-semibold text-ink">
            Court use in {monthName}
          </h3>
          <p className="mb-3 text-[0.9375rem] text-slate">
            Share of spots that were booked while the court was open (blocked times left out).
          </p>
          <ul className="flex flex-col gap-2.5">
            {courts.map((court) => (
              <li
                key={court.venue_id}
                className="grid grid-cols-[minmax(8rem,12rem)_minmax(0,1fr)_3.5rem] items-center gap-3"
              >
                <span className="truncate text-[0.9375rem] text-ink">{court.name}</span>
                <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-line">
                  <span
                    className="block h-full rounded-full bg-charcoal"
                    style={{ width: `${Math.min(100, court.utilization_pct)}%` }}
                  />
                </span>
                <span className="text-right text-[0.9375rem] font-semibold text-ink tabular-nums">
                  {Math.round(court.utilization_pct)}%
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
