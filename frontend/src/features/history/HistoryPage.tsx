import {
  Ban,
  CalendarCheck,
  CircleCheck,
  Download,
  History as HistoryIcon,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Tag,
  useToast,
  type TagTone,
} from '@/components/ui';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { useDebouncedValue } from '@/features/blocks/hooks';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import { useSports, useStaffHomeSummary, useVenues } from '@/lib/api/queries';
import type { ExportFormat, HistoryOutcome, HistoryParams, HistoryRow } from '@/lib/api/types';
import { officeReasonForStaff } from '@/lib/cancellationReason';
import { isDeletedUserEmail } from '@/lib/deletedUser';
import { addDays } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { monthStart, serverToday, weekStart, whenLabel } from './dates';
import { HistoryCharts } from './HistoryCharts';
import { downloadHistory, useHistory } from './queries';

/** The API's search bound (api-design.md: `q` at most 100 characters, else 422). */
const SEARCH_MAX = 100;

type StatusFilter = 'all' | 'booked' | 'played' | 'cancelled';
type RangePreset = 'today' | 'week' | 'last7' | 'month' | 'last30' | 'custom';

/** The Status dropdown (22 Dec 2026: was All / Played / Cancelled chips). "Booked" is a booking
 * still to be played, the API's `outcome=upcoming`, shown as "Booked" in the table. */
const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'booked', label: 'Booked' },
  { value: 'played', label: 'Played' },
  { value: 'cancelled', label: 'Cancelled' },
];

const OUTCOME_PARAM: Record<StatusFilter, HistoryOutcome | undefined> = {
  all: undefined,
  booked: 'upcoming',
  played: 'played',
  cancelled: 'cancelled',
};

const RANGE_LABEL: Record<RangePreset, string> = {
  today: 'today',
  week: 'this week',
  last7: 'in the last 7 days',
  month: 'this month',
  last30: 'in the last 30 days',
  custom: 'in these dates',
};

function rangeDates(preset: RangePreset, today: string, custom: { from: string; to: string }) {
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'week':
      return { from: weekStart(today), to: today };
    case 'last7':
      return { from: addDays(today, -6), to: today };
    case 'month':
      return { from: monthStart(today), to: today };
    case 'last30':
      return { from: addDays(today, -29), to: today };
    case 'custom':
      return { from: custom.from, to: custom.to };
  }
}

/** "Today, 11:00 PM" with the time and AM / PM kept together (a line breaks after the comma only). */
const keepTimeTogether = (label: string) => label.replace(/ ([AP]M)\b/g, '\u00a0$1');

/** The download's toast: say which kind of file was saved. */
const DOWNLOADED: Record<ExportFormat, string> = {
  csv: 'Spreadsheet downloaded.',
  xlsx: 'Excel file downloaded.',
};

/** The name, else the email; an anonymised student (G29 tombstone) reads "Deleted student". */
const studentName = (row: HistoryRow) =>
  row.student_name?.trim() ||
  (isDeletedUserEmail(row.student_email) ? 'Deleted student' : row.student_email);

/** "What happened" tag + extra words (why it was cancelled). */
function outcome(row: HistoryRow): {
  label: string;
  tone: TagTone;
  icon: LucideIcon;
  extra: string | null;
} {
  if (row.status === 'CONFIRMED') {
    return row.outcome === 'played'
      ? { label: 'Played', tone: 'green', icon: CircleCheck, extra: null }
      : { label: 'Booked', tone: 'blue', icon: CalendarCheck, extra: null };
  }
  if (row.status === 'CANCELLED_BY_USER') {
    return {
      // A staff member who cancelled their own booking is not a student (ADR-017).
      label: row.booked_by_staff ? 'Cancelled by staff member' : 'Cancelled by student',
      tone: 'neutral',
      icon: X,
      extra: row.cancellation_reason,
    };
  }
  return {
    label: 'Cancelled by office',
    tone: 'gold',
    icon: Ban,
    extra: officeReasonForStaff(row.cancellation_reason),
  };
}

/**
 * AD09 — History & export (both staff roles). Search, dates, sport,
 * court and Status (Booked, Played, Cancelled) filters; a table on desktop and cards on phones; "Download spreadsheet" (CSV)
 * and "Download Excel" with the same filters; "Show more" paging; the three charts below (G26).
 */
export default function HistoryPage() {
  const toast = useToast();
  const { data: summary } = useStaffHomeSummary();
  const serverNow = summary?.server_time ? Date.parse(summary.server_time) : undefined;
  const today = serverToday(summary?.server_time);
  const { data: sports = [] } = useSports();

  const [search, setSearch] = useState('');
  const [preset, setPreset] = useState<RangePreset>('week');
  const [custom, setCustom] = useState({ from: addDays(today, -6), to: today });
  const [sportId, setSportId] = useState('');
  const [venueId, setVenueId] = useState('');
  const { data: venues = [] } = useVenues(sportId ? Number(sportId) : undefined);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [downloading, setDownloading] = useState<ExportFormat | null>(null);
  // Set before the request, in the same click: `downloading` only disables the buttons after a
  // re-render, and three fast clicks saved two files (raters, 22 Dec 2026).
  const inFlight = useRef(false);
  const rangeErrorId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  /** "Show everyone" goes away once used: focus moves to the search box (round 3). */
  function showEveryone(event: MouseEvent<HTMLButtonElement>) {
    const active = document.activeElement;
    if (!active || active === document.body || active === event.currentTarget) {
      searchRef.current?.focus();
    }
    setStudent(null);
  }

  // `GET /sports` nests the courts under their sport; `useVenues` flattens them.
  const sportOfCourt = new Map(sports.flatMap((s) => s.venues.map((v) => [v.id, s.name] as const)));

  /**
   * "Badminton · Court 1" while every sport's courts are listed (four sports have a "Court 1");
   * the court alone once one sport is picked.
   */
  const courtLabel = (venue: (typeof venues)[number]) => {
    if (sportId) return venue.name;
    const sport = sportOfCourt.get(venue.id);
    return sport ? `${sport} · ${venue.name}` : venue.name;
  };

  const q = useDebouncedValue(search.trim(), 300);
  const range = rangeDates(preset, today, custom);
  const rangeError =
    preset === 'custom' && range.from > range.to
      ? 'The first date is after the last date.'
      : undefined;
  const params: HistoryParams = {
    q: q || undefined,
    from_date: range.from || undefined,
    to_date: range.to || undefined,
    sport_id: sportId ? Number(sportId) : undefined,
    venue_id: venueId ? Number(venueId) : undefined,
    outcome: OUTCOME_PARAM[status],
    user_id: student?.id,
  };
  // A reversed custom range is never sent (the API would answer 422): it is flagged instead.
  const history = useHistory(params, { enabled: !rangeError });
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const historyLoad = useLoadFailure(history, JSON.stringify(params));
  const pages = history.data?.pages ?? [];
  const rows = pages.flatMap((p) => p.items);
  const total = pages[0]?.total ?? 0;
  const userSummary = pages[0]?.user_summary;

  // "Show more" (review of #354, round 3): it goes away with the last page, so focus moves to the
  // first row it added (only if focus went with it); a retry that fails again says so ("Still
  // couldn't load more."), not the same words as before.
  const paramsKey = JSON.stringify(params);
  const [failedMore, setFailedMore] = useState({ key: '', count: 0 });
  const moreFailures = failedMore.key === paramsKey ? failedMore.count : 0;
  const focusRowAt = useRef<number | null>(null);
  useEffect(() => {
    const at = focusRowAt.current;
    if (at === null || rows.length <= at) return;
    focusRowAt.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    tbodyRef.current?.rows[at]?.querySelector<HTMLElement>('button, a')?.focus();
  }, [rows.length]);
  async function showMore() {
    focusRowAt.current = rows.length;
    const result = await history.fetchNextPage();
    if (result.isError) {
      focusRowAt.current = null;
      setFailedMore({ key: paramsKey, count: moreFailures + 1 });
    } else {
      setFailedMore({ key: '', count: 0 });
    }
  }

  async function download(format: ExportFormat) {
    if (inFlight.current) return;
    inFlight.current = true;
    setDownloading(format);
    // What the person typed, even inside the list's 300 ms wait: otherwise the file is the whole history.
    const exportParams: HistoryParams = {
      ...params,
      q: search.trim() || undefined,
    };
    try {
      await downloadHistory(exportParams, format);
      toast.show({ tone: 'success', icon: Download, message: DOWNLOADED[format] });
    } catch (error) {
      // A 422 carries a plain sentence from the server ("more than 100,000 bookings…").
      const message = isApiError(error, 'VALIDATION_ERROR')
        ? error.message
        : getErrorMessage(error);
      toast.show({ tone: 'danger', message });
    } finally {
      inFlight.current = false;
      setDownloading(null);
    }
  }

  return (
    <div className="min-w-0">
      <PageHeader
        title="History & export"
        subtitle="Every booking and cancellation. Download for reports."
        actions={
          // Equal widths on a phone (they were 233 and 182 px).
          <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 md:flex md:flex-wrap">
            <Button
              variant="secondary"
              leadingIcon={Download}
              loading={downloading === 'csv'}
              // Only the other button is disabled: this one keeps focus while it works (loading
              // makes it aria-disabled), as a disabled button drops focus to <body> (round 3).
              disabled={(downloading !== null && downloading !== 'csv') || Boolean(rangeError)}
              onClick={() => void download('csv')}
            >
              Download spreadsheet
            </Button>
            <Button
              variant="secondary"
              leadingIcon={Download}
              loading={downloading === 'xlsx'}
              disabled={(downloading !== null && downloading !== 'xlsx') || Boolean(rangeError)}
              onClick={() => void download('xlsx')}
            >
              Download Excel
            </Button>
          </div>
        }
      />

      {/* Equal filter boxes that end at the table's edge (they were 176/176/224/176 px, with
          "All statuses" alone on a row). */}
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-end">
        <div className="relative xl:w-80 xl:shrink-0">
          <Search
            aria-hidden="true"
            size={20}
            strokeWidth={2}
            className="pointer-events-none absolute bottom-3.5 left-3.5 text-slate"
          />
          <Input
            ref={searchRef}
            label="Search"
            hideLabel
            type="search"
            placeholder="Student name or email"
            value={search}
            maxLength={SEARCH_MAX}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-11"
          />
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:flex-1">
          <Select
            label="Dates"
            hideLabel
            value={preset}
            onChange={(e) => setPreset(e.target.value as RangePreset)}
            options={[
              { value: 'today', label: 'Today' },
              { value: 'week', label: 'This week' },
              { value: 'last7', label: 'Last 7 days' },
              { value: 'month', label: 'This month' },
              { value: 'last30', label: 'Last 30 days' },
              { value: 'custom', label: 'Pick dates…' },
            ]}
            className="font-semibold"
          />
          <Select
            label="Sport"
            hideLabel
            value={sportId}
            onChange={(e) => {
              setSportId(e.target.value);
              setVenueId('');
            }}
            options={[
              { value: '', label: 'All sports' },
              ...sports.map((s) => ({ value: String(s.id), label: s.name })),
            ]}
            className="font-semibold"
          />
          <Select
            label="Court"
            hideLabel
            value={venueId}
            onChange={(e) => setVenueId(e.target.value)}
            options={[
              { value: '', label: 'All courts' },
              ...venues.map((v) => ({ value: String(v.id), label: courtLabel(v) })),
            ]}
            className="font-semibold"
          />
          <Select
            label="Status"
            hideLabel
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
            options={STATUS_OPTIONS}
            className="font-semibold"
          />
        </div>
      </div>

      {preset === 'custom' && (
        // The range error is said once, under both dates, so neither input is pushed out of line
        // (it sat above From only). Upcoming dates are allowed: "Booked" bookings ahead can be
        // listed and exported (22 Dec 2026; booking ahead is capped by Booking rules anyway).
        <div className="mb-4">
          <div className="grid max-w-md grid-cols-2 items-start gap-3">
            <Input
              label="From"
              type="date"
              value={custom.from}
              max={custom.to || undefined}
              onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
              aria-invalid={rangeError ? true : undefined}
              aria-describedby={rangeError ? rangeErrorId : undefined}
            />
            <Input
              label="To"
              type="date"
              value={custom.to}
              onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
              aria-invalid={rangeError ? true : undefined}
              aria-describedby={rangeError ? rangeErrorId : undefined}
            />
          </div>
          {rangeError && (
            <p
              id={rangeErrorId}
              role="alert"
              className="mt-1.5 text-[0.9375rem] font-semibold text-danger"
            >
              {rangeError}
            </p>
          )}
        </div>
      )}

      {student && (
        <Card className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2" padding="sm">
          <p className="font-semibold text-ink">{student.name}</p>
          {userSummary && (
            <p className="text-[0.9375rem] text-charcoal">
              {userSummary.bookings} {userSummary.bookings === 1 ? 'booking' : 'bookings'} ·{' '}
              {userSummary.played ?? 0} played · {userSummary.cancellations} cancelled{' '}
              {RANGE_LABEL[preset]}
            </p>
          )}
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={X}
            onClick={showEveryone}
            className="ml-auto"
          >
            Show everyone
          </Button>
        </Card>
      )}

      {rangeError ? (
        <Banner tone="info" text="Fix the dates above to see bookings." />
      ) : history.isPending && !historyLoad.failed ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-14 rounded-au" />
          <Skeleton className="h-14 rounded-au" />
          <Skeleton className="h-14 rounded-au" />
        </div>
      ) : historyLoad.failed ? (
        <Banner
          tone="danger"
          title="We couldn't load the history"
          text={getErrorMessage(historyLoad.error)}
          action={
            <TryAgainButton
              retry={historyLoad}
              failedText="Still couldn't load."
              // The first booking it loaded, where the notice was, as "Show more" does for the rows
              // it adds: the h1 is above all the filters (round 4). Not the table: focusable, it
              // caught every click in a cell (round 5, staff-r4-3). Nothing found: the h1.
              focusTarget={() =>
                tbodyRef.current?.rows[0]?.querySelector<HTMLElement>('button, a') ?? null
              }
            />
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={HistoryIcon}
          title="Nothing found"
          text="No bookings match these filters. Try other dates or clear the search."
        />
      ) : (
        <>
          {/* Fixed columns from a tablet up: auto layout gave "When" 81 px (3 lines) and the court
              up to 5 lines while Student had 500 px spare (raters, 22 Dec 2026). A fixed column
              cannot grow, so a long unbroken court name, email or reason breaks inside its cell
              (wrap-anywhere) instead of pushing the page sideways (review of #354, H3). */}
          <table
            aria-busy={history.isPlaceholderData}
            className="w-full border-separate border-spacing-0 text-left max-md:block md:table-fixed"
          >
            <caption className="sr-only">Bookings {RANGE_LABEL[preset]}</caption>
            <colgroup className="max-md:hidden">
              <col className="w-[20%]" />
              <col className="w-[22%]" />
              <col className="w-[24%]" />
              <col className="w-[10%]" />
              <col className="w-[24%]" />
            </colgroup>
            {/* data-sticky-head: while these names stick under the bar the page's scroll padding
                adds their row (index.css), so focus moved back up the list is never left under
                them (QA 26 Dec 2026, round 3). Keep the row one line of text-sm, py-2.5 and a
                1 px border above and below: 2.5rem + 2px, the height index.css counts on. */}
            <thead data-sticky-head="" className="max-md:sr-only">
              <tr className="text-sm font-semibold text-charcoal">
                {['When', 'Court', 'Student', 'People', 'What happened'].map((h, i) => (
                  <th
                    key={h}
                    scope="col"
                    // Sticky under the app bar, so a long list keeps its column names. On a short
                    // screen (a phone on its side) the app bar scrolls away, so it sticks at the top.
                    // Under the phone bar's real height (StaffLayout publishes it): it grows with
                    // the text, and at 200% covered these names (QA 25 Dec 2026, round 2).
                    className={`z-10 border-y border-line bg-paper px-4 py-2.5 whitespace-nowrap md:sticky md:top-[var(--staff-appbar-height,calc(var(--spacing-appbar)+env(safe-area-inset-top)))] max-lg:[@media(max-height:500px)]:top-[env(safe-area-inset-top)] lg:top-16 ${i === 0 ? 'rounded-tl-xl border-l' : ''} ${i === 4 ? 'rounded-tr-xl border-r' : ''}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={tbodyRef} className="max-md:flex max-md:flex-col max-md:gap-3">
              {rows.map((row, index) => {
                const o = outcome(row);
                const last = index === rows.length - 1;
                const cell = 'border-line bg-white px-4 py-3 md:border-b';
                return (
                  <tr
                    key={row.booking_id}
                    className="max-md:grid max-md:grid-cols-1 max-md:gap-1 max-md:rounded-au max-md:border max-md:border-line max-md:bg-white max-md:p-4"
                  >
                    <td
                      className={`${cell} md:border-l max-md:p-0 max-md:font-semibold ${last ? 'md:rounded-bl-xl' : ''}`}
                    >
                      {keepTimeTogether(whenLabel(row.start_time, serverNow))}
                    </td>
                    <td className={`${cell} wrap-anywhere max-md:p-0 max-md:text-slate`}>
                      {row.sport_name} · {row.venue_name}
                    </td>
                    <td className={`${cell} wrap-anywhere max-md:p-0`}>
                      <button
                        type="button"
                        onClick={() => setStudent({ id: row.user_id, name: studentName(row) })}
                        // 44 px touch target (#92): the 24 px line plus an invisible ::before 10 px
                        // above and below, inside the cell padding, so the row keeps its height.
                        className="relative min-w-11 rounded text-left font-semibold wrap-anywhere text-ink underline-offset-2 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] hover:text-au-red hover:underline"
                      >
                        {studentName(row)}
                        <span className="sr-only">: show only their bookings</span>
                      </button>
                      {row.booked_by_staff && (
                        <>
                          {' '}
                          <StaffBookingTag className="ml-1 align-middle" />
                        </>
                      )}
                    </td>
                    <td className={`${cell} tabular-nums max-md:p-0 max-md:text-slate`}>
                      <span className="md:hidden">People: </span>
                      {row.player_count != null ? row.player_count : '—'}
                    </td>
                    <td
                      className={`${cell} wrap-anywhere md:border-r max-md:p-0 max-md:pt-1 ${last ? 'md:rounded-br-xl' : ''}`}
                    >
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Tag tone={o.tone} icon={o.icon} size="sm" wrap>
                          {o.label}
                        </Tag>
                        {o.extra && (
                          <span className="min-w-0 text-sm wrap-anywhere text-slate">
                            {o.extra}
                          </span>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[0.9375rem] text-slate" aria-live="polite">
              Showing {rows.length} of {total} {RANGE_LABEL[preset]}
            </p>
            {/* The rows shown stay; only the page that failed is said (it swapped the table out). */}
            {history.isFetchNextPageError && (
              <p className="text-[0.9375rem] font-semibold text-danger" role="alert">
                {moreFailures > 1 ? "Still couldn't load more. " : ''}
                {getErrorMessage(history.error)}
              </p>
            )}
            {history.hasNextPage && (
              <Button
                variant="secondary"
                size="sm"
                loading={history.isFetchingNextPage}
                onClick={() => void showMore()}
              >
                Show more
              </Button>
            )}
          </div>
        </>
      )}

      <HistoryCharts today={today} />
    </div>
  );
}
