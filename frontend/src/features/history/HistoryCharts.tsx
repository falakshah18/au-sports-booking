import { Download } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Banner, Button, Skeleton, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { ExportFormat, IsoDate } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatLongDate } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import {
  barPercent,
  chartRange,
  courtSeries,
  formatCount,
  hourRangeLabel,
  hourSeries,
  monthSeries,
  peakHours,
} from './chartData';
import { downloadAnalytics, useAnalytics } from './queries';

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
  className,
}: {
  title: string;
  summary: string;
  bars: ReactNode;
  table: (className: string) => ReactNode;
  /** Extra placement classes from the grid (e.g. the tall "Use by court" card spanning both rows). */
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  return (
    <figure
      className={cn(
        'm-0 flex min-w-0 flex-col rounded-au border border-line bg-white p-4 md:p-5',
        className,
      )}
    >
      <figcaption>
        <h3 className="font-semibold text-ink">{title}</h3>
        <p className="mt-0.5 text-[0.9375rem] text-slate">{summary}</p>
      </figcaption>
      <div aria-hidden="true" className="mt-4">
        {bars}
      </div>
      <div className="mt-3">
        {/* -ml-4: the ghost button's padding, so its words line up with the chart title. */}
        <Button
          variant="ghost"
          size="sm"
          className="-ml-4"
          aria-label={`${showTable ? 'Hide' : 'Show'} the numbers for ${title}`}
          aria-expanded={showTable}
          aria-controls={tableId}
          onClick={() => setShowTable((v) => !v)}
        >
          {showTable ? 'Hide the numbers' : 'Show the numbers'}
        </Button>
      </div>
      <div
        id={tableId}
        className={cn('min-w-0', showTable ? 'overflow-x-auto' : 'relative overflow-hidden')}
      >
        {/* `w-full` and `sr-only` both set `width`, and `w-full` wins in the stylesheet: together
            they made a hidden table as wide as the viewport and stretched the page. The wrapper is
            also the table's containing block (`relative`) so it can clip it: an `sr-only` table
            keeps its min-content width, which overflowed the page on phones. */}
        {table(
          cn('mt-2 border-collapse text-left text-[0.9375rem]', showTable ? 'w-full' : 'sr-only'),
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
    <li className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,4.75rem)] items-center gap-3">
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
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const analyticsLoad = useLoadFailure(analytics, `${range.from}|${range.to}`);
  const toast = useToast();
  const [downloading, setDownloading] = useState<ExportFormat | null>(null);
  const headingId = useId();

  async function downloadStats(format: ExportFormat) {
    setDownloading(format);
    try {
      await downloadAnalytics({ from_date: range.from, to_date: range.to }, format);
      toast.show({ tone: 'success', icon: Download, message: 'Usage stats downloaded.' });
    } catch (error) {
      toast.show({ tone: 'danger', message: getErrorMessage(error) });
    } finally {
      setDownloading(null);
    }
  }

  let body: ReactNode;
  if (analytics.isPending && !analyticsLoad.failed) {
    body = (
      <div className="grid gap-4 xl:grid-cols-2" aria-busy="true">
        <Skeleton className="h-56 rounded-au" />
        <Skeleton className="h-56 rounded-au" />
        <Skeleton className="h-56 rounded-au" />
      </div>
    );
  } else if (!analytics.data) {
    body = (
      <Banner
        tone="danger"
        title="We couldn't load the charts"
        text={getErrorMessage(analyticsLoad.error ?? analytics.error)}
        action={
          <TryAgainButton
            retry={analyticsLoad}
            failedText="Still couldn't load."
            // The charts' own heading: the page h1 is far above, past the table (round 4, r3-7).
            focusTarget={() => document.getElementById(headingId)}
          />
        }
      />
    );
  } else {
    const data = analytics.data;
    const months = monthSeries(data.monthly ?? [], range.from, range.to);
    const monthTotal = months.reduce((sum, m) => sum + m.bookings, 0);
    const monthMax = Math.max(0, ...months.map((m) => m.bookings));
    const busiestMonth = months.find((m) => m.bookings === monthMax && monthMax > 0);
    // Staff members' own bookings are counted like any other and named (open item 36).
    const staffBookings = data.totals?.staff_bookings ?? 0;
    const ofWhichStaff =
      staffBookings > 0 ? `, ${formatCount(staffBookings)} of them by staff` : '';

    const courts = courtSeries(data.by_court ?? []);
    const topCourt = courts.find((c) => c.used);

    const hours = hourSeries(data.by_hour ?? []);
    const hourMax = Math.max(0, ...hours.map((h) => h.bookings));
    const peak = peakHours(hours);
    const monthPlayers = new Map((data.monthly ?? []).map((m) => [m.month, m.total_players]));
    const courtStats = new Map((data.by_court ?? []).map((c) => [c.venue_id, c]));
    const hourPlayers = new Map((data.by_hour ?? []).map((h) => [h.hour, h.total_players]));
    const sports = data.by_sport ?? [];
    const totalPlayers = data.totals?.total_players ?? 0;
    const reportedBookings = data.totals?.reported_bookings ?? 0;
    const avgPartySize = data.totals?.avg_party_size ?? null;
    const headcountNote =
      reportedBookings === 0
        ? 'No group size data yet'
        : reportedBookings < monthTotal
          ? `Avg ${avgPartySize} across ${formatCount(reportedBookings)} of ${formatCount(monthTotal)} bookings`
          : `Avg ${avgPartySize} per booking`;

    body = (
      <>
        {monthTotal === 0 && (
          <p className="mb-3 text-[0.9375rem] text-charcoal">No bookings in these 12 months yet.</p>
        )}
        <ul className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <li className="rounded-au border border-line bg-white p-3.5">
            <p className="text-xs font-semibold text-slate">Bookings</p>
            <p className="mt-1 font-display text-2xl text-ink tabular-nums">
              {formatCount(monthTotal)}
            </p>
          </li>
          <li className="rounded-au border border-line bg-white p-3.5">
            <p className="text-xs font-semibold text-slate">Total people</p>
            <p className="mt-1 font-display text-2xl text-ink tabular-nums">
              {reportedBookings === 0 ? '—' : formatCount(totalPlayers)}
            </p>
            <p className="mt-0.5 text-xs text-slate">{headcountNote}</p>
          </li>
          <li className="rounded-au border border-line bg-white p-3.5">
            <p className="text-xs font-semibold text-slate">Court utilisation</p>
            <p className="mt-1 font-display text-2xl text-ink tabular-nums">
              {data.utilization_pct}%
            </p>
          </li>
          <li className="rounded-au border border-line bg-white p-3.5">
            <p className="text-xs font-semibold text-slate">Active users</p>
            <p className="mt-1 font-display text-2xl text-ink tabular-nums">
              {formatCount(data.active_users ?? 0)}
            </p>
          </li>
        </ul>
        {/* `items-start` so each card fits its own content: the default stretch left a big blank
            area inside the shorter "Bookings per month" card whenever a card in its row was taller
            (and expanded further with "Show the numbers"). From xl, "Use by court" (the long list
            of every court) takes the right column across both rows, with "Bookings per month" and
            "Busiest hours" stacked on the left, so no row has an orphaned half-width card. The rows
            are `auto 1fr`: opening "Use by court"'s numbers grows only the second row instead of
            sharing the extra height between both, so "Busiest hours" stays right under "Bookings
            per month" and does not jump down. */}
        <div className="grid items-start gap-4 xl:grid-cols-2 xl:grid-rows-[auto_1fr]">
          <ChartFigure
            title="Bookings per month"
            summary={
              busiestMonth
                ? `${plural(monthTotal, 'booking', 'bookings')} in all${ofWhichStaff}; the busiest month was ${busiestMonth.long} (${formatCount(busiestMonth.bookings)}).`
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
                    <th scope="col" className={th}>
                      People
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
                      <td className={td}>{formatCount(monthPlayers.get(m.month) ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          />

          <ChartFigure
            title="Use by court"
            className="xl:col-start-2 xl:row-span-2 xl:row-start-1"
            summary={
              topCourt
                ? `Share of open court time that was booked (blocked times left out). Most used: ${topCourt.name} (${topCourt.useLabel}).`
                : 'Share of open court time that was booked (blocked times left out). No court has been used yet.'
            }
            bars={
              courts.length > 0 ? (
                <ul className="flex flex-col gap-2.5">
                  {courts.map((c) => (
                    <BarRow
                      key={c.venueId}
                      label={c.name}
                      pct={barPercent(c.pct, 100)}
                      value={c.useLabel}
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
                      People
                    </th>
                    <th scope="col" className={th}>
                      Time booked
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {courts.length === 0 ? (
                    <tr>
                      <td colSpan={4} className={td}>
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
                        <td className={td}>
                          {courtStats.get(c.venueId)?.avg_party_size != null
                            ? formatCount(courtStats.get(c.venueId)?.total_players ?? 0)
                            : '—'}
                        </td>
                        <td className={td}>{c.useLabel}</td>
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
                    <th scope="col" className={th}>
                      People
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {hours.length === 0 ? (
                    <tr>
                      <td colSpan={3} className={td}>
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
                        <td className={td}>{formatCount(hourPlayers.get(h.hour) ?? 0)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          />
        </div>
        {sports.length > 0 && (
          <div className="mt-4 rounded-au border border-line bg-white p-4 md:p-5">
            <h3 className="font-semibold text-ink">People &amp; usage by sport</h3>
            <p className="mt-0.5 text-[0.9375rem] text-slate">
              Total bookings, expected headcount, average group size and court utilisation.
            </p>
            <div
              className="mt-3 overflow-x-auto"
              role="region"
              aria-label="People and usage by sport, scrolls sideways"
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
            >
              <table className="w-full border-collapse text-left text-[0.9375rem]">
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Sport
                    </th>
                    <th scope="col" className={th}>
                      Bookings
                    </th>
                    <th scope="col" className={th}>
                      People
                    </th>
                    <th scope="col" className={th}>
                      Avg group size
                    </th>
                    <th scope="col" className={th}>
                      Utilisation
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sports.map((s) => (
                    <tr key={s.sport_id}>
                      <th scope="row" className={cn(td, 'font-normal')}>
                        {s.sport_name}
                      </th>
                      <td className={td}>{formatCount(s.bookings)}</td>
                      <td className={td}>
                        {s.avg_party_size != null ? formatCount(s.total_players) : '—'}
                      </td>
                      <td className={td}>{s.avg_party_size != null ? s.avg_party_size : '—'}</td>
                      <td className={td}>{s.utilization_pct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} className="mt-10">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={headingId} className="text-[1.0625rem] font-semibold text-ink">
            Bookings over the last 12 months
          </h2>
          <p className="text-[0.9375rem] text-slate">
            {formatLongDate(range.from)} to {formatLongDate(range.to)}. Games played count;
            cancellations don&apos;t.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={Download}
            loading={downloading === 'csv'}
            disabled={downloading !== null}
            onClick={() => void downloadStats('csv')}
          >
            Download stats CSV
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={Download}
            loading={downloading === 'xlsx'}
            disabled={downloading !== null}
            onClick={() => void downloadStats('xlsx')}
          >
            Download stats Excel
          </Button>
        </div>
      </div>
      {body}
    </section>
  );
}
