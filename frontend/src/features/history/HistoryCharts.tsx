import { useId, useState, type ReactNode } from 'react';
import { Banner, Button, Skeleton } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import type { IsoDate } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { env } from '@/lib/env';
import { formatLongDate } from '@/lib/time';
import {
  barPercent,
  chartRange,
  courtSeries,
  formatCount,
  hourRangeLabel,
  hourSeries,
  monthSeries,
} from './chartData';
import { useAnalytics } from './queries';

const plural = (n: number, one: string, many: string) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

/**
 * One chart: a heading and a one-line summary (the text alternative), the bars (decorative, hidden
 * from screen readers) and the same numbers as a real table. The table is always there for screen
 * readers and can be shown to everyone with "Show the numbers" (#92).
 */
function ChartFigure({
  title,
  summary,
  bars,
  table,
}: {
  title: string;
  summary: string;
  bars: ReactNode;
  table: (className: string) => ReactNode;
}) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  return (
    <figure className="m-0 flex min-w-0 flex-col rounded-xl border border-line bg-white p-4 md:p-5">
      <figcaption>
        <h3 className="font-semibold text-ink">{title}</h3>
        <p className="mt-0.5 text-[0.9375rem] text-slate">{summary}</p>
      </figcaption>
      <div aria-hidden="true" className="mt-4">
        {bars}
      </div>
      <div className="mt-3">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`${showTable ? 'Hide' : 'Show'} the numbers for ${title}`}
          aria-expanded={showTable}
          aria-controls={tableId}
          onClick={() => setShowTable((v) => !v)}
        >
          {showTable ? 'Hide the numbers' : 'Show the numbers'}
        </Button>
      </div>
      <div id={tableId}>
        {table(
          cn('mt-2 w-full border-collapse text-left text-[0.9375rem]', !showTable && 'sr-only'),
        )}
      </div>
    </figure>
  );
}

const th = 'border-b border-line px-2 py-1.5 font-semibold text-charcoal';
const td = 'border-b border-line px-2 py-1.5 tabular-nums text-ink';

/** A horizontal bar row: label, bar, value (the bar only echoes the written value). */
function BarRow({
  label,
  pct,
  value,
  strong = false,
}: {
  label: string;
  pct: number;
  value: string;
  strong?: boolean;
}) {
  return (
    <li className="grid grid-cols-[minmax(6rem,11rem)_minmax(0,1fr)_3.5rem] items-center gap-3">
      <span className="truncate text-[0.9375rem] text-ink">{label}</span>
      <span className="h-2.5 overflow-hidden rounded-full bg-line">
        <span
          className={cn('block h-full rounded-full', strong ? 'bg-au-red' : 'bg-charcoal')}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="text-right text-[0.9375rem] font-semibold text-ink tabular-nums">
        {value}
      </span>
    </li>
  );
}

/**
 * The three History & export charts (G26/H26, for the sports director): bookings per month, use
 * by court and busiest hours, over the last 12 months. No other charts or tiles.
 */
export function HistoryCharts({ today }: { today: IsoDate }) {
  const range = chartRange(today);
  const analytics = useAnalytics({ from_date: range.from, to_date: range.to });
  const headingId = useId();
  // Dev server only: the charts come from MSW, so say so instead of passing them off as real.
  const sampleNumbers = env.mockAreas.includes('staffAnalytics');

  let body: ReactNode;
  if (analytics.isPending) {
    body = (
      <div className="grid gap-4 xl:grid-cols-2" aria-busy="true">
        <Skeleton className="h-56 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    );
  } else if (isApiError(analytics.error) && analytics.error.status === 404) {
    // GET /admin/analytics is not built yet (#73): the real API answers 404 for the route. Not an
    // error the user can fix or retry, and not "cancelled or removed".
    body = (
      <p className="text-[0.9375rem] text-charcoal">
        The charts aren't ready yet. The bookings above are up to date.
      </p>
    );
  } else if (analytics.error) {
    body = (
      <Banner
        tone="danger"
        title="We couldn't load the charts"
        text={getErrorMessage(analytics.error)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void analytics.refetch()}>
            Try again
          </Button>
        }
      />
    );
  } else {
    const data = analytics.data;
    const months = monthSeries(data.monthly ?? [], range.from, range.to);
    const monthTotal = months.reduce((sum, m) => sum + m.bookings, 0);
    const monthMax = Math.max(0, ...months.map((m) => m.bookings));
    const busiestMonth = months.find((m) => m.bookings === monthMax && monthMax > 0);

    const courts = courtSeries(data.by_court ?? []);
    const topCourt = courts.find((c) => c.usePct > 0);

    const hours = hourSeries(data.by_hour ?? []);
    const hourMax = Math.max(0, ...hours.map((h) => h.bookings));
    const peak = [...hours]
      .filter((h) => h.bookings > 0)
      .sort((a, b) => b.bookings - a.bookings || a.hour - b.hour)
      .slice(0, 3)
      .map((h) => h.hour);

    body = (
      <>
        {sampleNumbers && (
          <Banner
            className="mb-3"
            tone="warn"
            title="Sample numbers, not real bookings"
            text="The usage numbers aren't built yet (#73), so the mock backend (staffAnalytics in VITE_MOCK_AREAS) draws these charts."
          />
        )}
        {monthTotal === 0 && (
          <p className="mb-3 text-[0.9375rem] text-charcoal">No bookings in these 12 months yet.</p>
        )}
        <div className="grid gap-4 xl:grid-cols-2">
          <ChartFigure
            title="Bookings per month"
            summary={
              busiestMonth
                ? `${plural(monthTotal, 'booking', 'bookings')} in all; the busiest month was ${busiestMonth.long} (${formatCount(busiestMonth.bookings)}).`
                : 'Each month is zero so far.'
            }
            bars={
              <div
                className="grid items-end gap-1"
                style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}
              >
                {months.map((m) => (
                  <div key={m.month} className="flex min-w-0 flex-col items-center gap-1">
                    <span className="hidden text-xs text-slate tabular-nums sm:block">
                      {formatCount(m.bookings)}
                    </span>
                    <div className="flex h-32 w-full items-end">
                      <div
                        className="w-full rounded-t bg-charcoal"
                        style={{ height: `${barPercent(m.bookings, monthMax)}%` }}
                      />
                    </div>
                    <span className="text-xs text-slate">{m.short}</span>
                  </div>
                ))}
              </div>
            }
            table={(className) => (
              <table className={className}>
                <caption className="sr-only">Bookings per month</caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Month
                    </th>
                    <th scope="col" className={th}>
                      Bookings
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.month}>
                      <th scope="row" className={cn(td, 'font-normal')}>
                        {m.long}
                      </th>
                      <td className={td}>{formatCount(m.bookings)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          />

          <ChartFigure
            title="Use by court"
            summary={
              topCourt
                ? `Share of open court time that was booked (blocked times left out). Most used: ${topCourt.name} (${topCourt.usePct}%).`
                : 'Share of open court time that was booked (blocked times left out). No court has been used yet.'
            }
            bars={
              courts.length > 0 ? (
                <ul className="flex flex-col gap-2.5">
                  {courts.map((c) => (
                    <BarRow
                      key={c.venueId}
                      label={c.name}
                      pct={barPercent(c.usePct, 100)}
                      value={`${c.usePct}%`}
                    />
                  ))}
                </ul>
              ) : (
                <p className="text-[0.9375rem] text-slate">No courts to show.</p>
              )
            }
            table={(className) => (
              <table className={className}>
                <caption className="sr-only">Use by court</caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Court
                    </th>
                    <th scope="col" className={th}>
                      Bookings
                    </th>
                    <th scope="col" className={th}>
                      Time booked
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {courts.length === 0 ? (
                    <tr>
                      <td colSpan={3} className={td}>
                        No courts to show.
                      </td>
                    </tr>
                  ) : (
                    courts.map((c) => (
                      <tr key={c.venueId}>
                        <th scope="row" className={cn(td, 'font-normal')}>
                          {c.name}
                        </th>
                        <td className={td}>{formatCount(c.bookings)}</td>
                        <td className={td}>{c.usePct}%</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          />

          <ChartFigure
            title="Busiest hours"
            summary={
              peak.length > 0
                ? `Bookings by start time (IST). Busiest: ${peak.map(hourRangeLabel).join(', ')}.`
                : 'Bookings by start time (IST). No bookings yet, so no busy hours.'
            }
            bars={
              hours.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {hours.map((h) => (
                    <BarRow
                      key={h.hour}
                      label={hourRangeLabel(h.hour)}
                      pct={barPercent(h.bookings, hourMax)}
                      value={formatCount(h.bookings)}
                      strong={peak.includes(h.hour)}
                    />
                  ))}
                </ul>
              ) : (
                <p className="text-[0.9375rem] text-slate">No bookings yet.</p>
              )
            }
            table={(className) => (
              <table className={className}>
                <caption className="sr-only">Busiest hours</caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Start time
                    </th>
                    <th scope="col" className={th}>
                      Bookings
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {hours.length === 0 ? (
                    <tr>
                      <td colSpan={2} className={td}>
                        No bookings yet.
                      </td>
                    </tr>
                  ) : (
                    hours.map((h) => (
                      <tr key={h.hour}>
                        <th scope="row" className={cn(td, 'font-normal')}>
                          {hourRangeLabel(h.hour)}
                        </th>
                        <td className={td}>{formatCount(h.bookings)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          />
        </div>
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} className="mt-10">
      <h2 id={headingId} className="text-lg font-bold text-ink">
        Bookings over the last 12 months
      </h2>
      <p className="mb-3 text-[0.9375rem] text-slate">
        {formatLongDate(range.from)} to {formatLongDate(range.to)}. Games played and no-shows count;
        cancellations don't.
      </p>
      {body}
    </section>
  );
}
