import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bot, ChevronLeft, ChevronRight, Download, ListChecks } from 'lucide-react';
import { useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  Avatar,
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
} from '@/components/ui';
import { useDebouncedValue } from '@/features/blocks/hooks';
import { useStaff } from '@/features/staff/queries';
import { isApiError } from '@/lib/api/client';
import { getAuditLogs } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { queryKeys } from '@/lib/api/queryKeys';
import type { AuditEntry, AuditParams, ExportFormat, Role } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { withoutDeletedUserEmails } from '@/lib/deletedUser';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import {
  actionLabel,
  actorWords,
  auditWhen,
  auditWhenFull,
  detailLines,
  roleWords,
  type DetailLine,
} from './auditCopy';
import { EmailProblems } from './EmailProblems';
import { downloadAuditLog } from './queries';

const PAGE_SIZE = 25;
/** The API's search bounds (api-design.md: trimmed, 2–100 characters). */
const SEARCH_MIN = 2;
const SEARCH_MAX = 100;

const count = (n: number) => new Intl.NumberFormat('en-IN').format(n);

/** A detail line with user-typed values isolated, so Arabic, Hindi or Gujarati text reads right. */
function DetailLineView({ line }: { line: DetailLine }) {
  const value = (text: string) => <bdi dir="auto">{text}</bdi>;
  switch (line.kind) {
    case 'change':
      return (
        <li>
          {line.label}: {value(line.before)} → {value(line.after)}
        </li>
      );
    case 'set':
      return (
        <li>
          {line.label}: {value(line.value)}
        </li>
      );
    case 'removed':
      return (
        <li>
          {line.label} was {value(line.value)}
        </li>
      );
    case 'unchanged':
      return (
        <li>
          {line.label}: {value(line.value)} (unchanged)
        </li>
      );
  }
}

function AuditRow({
  row,
  currentRoles,
  now,
}: {
  row: AuditEntry;
  currentRoles: ReadonlyMap<string, Role>;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const summaryId = useId();
  const actor = actorWords(row, currentRoles);
  const lines = detailLines(row.details);
  return (
    <li className="flex gap-3 border-t border-line px-4 py-4 first:border-t-0 md:px-5">
      {actor.system ? (
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-paper text-charcoal"
        >
          <Bot size={18} strokeWidth={2} />
        </span>
      ) : (
        <Avatar name={actor.name} tone="gold" size="sm" className="mt-0.5" />
      )}
      <div className="min-w-0 flex-1">
        {/* An English sentence, so left to right: with dir="auto" a sentence that starts with an
            Arabic name was laid out right to left, its words reordered (raters, 22 Dec 2026). The
            names inside still read in their own direction (Unicode bidi). */}
        <p id={summaryId} dir="ltr" className="text-ink [overflow-wrap:anywhere]">
          {withoutDeletedUserEmails(row.summary)}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.9375rem] text-slate">
          <span dir="auto" className="font-semibold text-charcoal [overflow-wrap:anywhere]">
            {actor.name}
          </span>
          {actor.role && (
            <Tag tone="neutral" size="sm">
              {actor.role}
            </Tag>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={row.created_at} title={auditWhenFull(row.created_at)}>
            {auditWhen(row.created_at, now)}
          </time>
          <span aria-hidden="true">·</span>
          <span>{actionLabel(row.action_type)}</span>
        </p>
        {lines.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              aria-describedby={summaryId}
              onClick={() => setOpen((v) => !v)}
              className="mt-1 -ml-1 inline-flex min-h-11 items-center rounded px-1 text-[0.9375rem] font-semibold text-au-red underline-offset-2 hover:underline"
            >
              {open ? 'Hide details' : 'Show details'}
            </button>
            {open && (
              <ul
                id={detailsId}
                className="mt-1 flex flex-col gap-0.5 rounded-au bg-paper px-3 py-2 text-[0.9375rem] text-charcoal [overflow-wrap:anywhere]"
              >
                {lines.map((line, i) => (
                  <DetailLineView key={i} line={line} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/**
 * Activity log (Super admins and Admins; `VIEW_AUDIT_LOG`). Who changed what and when, newest
 * first: a search, "Who" and IST dates; each row says who did it, their role
 * (G32), when (IST) and what, with the before → after details folded away; numbered pages for a
 * long log. "Download spreadsheet" (CSV) and "Download Excel" save every row for the current
 * filters, as History does. Email problems sit at the top (#81).
 */
export default function AuditPage() {
  const toast = useToast();
  const staff = useStaff();
  const [search, setSearch] = useState('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [downloading, setDownloading] = useState<ExportFormat | null>(null);
  // Set in the same click, before the request: three fast clicks used to send two (raters 22 Dec).
  const inFlight = useRef(false);
  const rangeErrorId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const liveSearch = search.trim();
  const q = useDebouncedValue(liveSearch, 300);
  const searchTooShort = q.length > 0 && q.length < SEARCH_MIN;
  const rangeError = from && to && from > to ? 'The first date is after the last date.' : undefined;
  const searching = liveSearch !== '';
  const filtered = Boolean(searching || actor || from || to);

  const params: AuditParams = {
    actor_id: actor || undefined,
    q: q.length >= SEARCH_MIN ? q : undefined,
    from_date: from || undefined,
    to_date: to || undefined,
  };
  const log = useQuery({
    queryKey: [...queryKeys.admin.audit(params), page],
    queryFn: ({ signal }) => getAuditLogs({ ...params, page, page_size: PAGE_SIZE }, { signal }),
    // A reversed range is never sent (the API answers 422): it is flagged beside the dates.
    enabled: !rangeError,
    staleTime: 15_000,
    // The current page stays on screen while the next one loads.
    placeholderData: keepPreviousData,
  });
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const logLoad = useLoadFailure(log, JSON.stringify([params, page]));

  const currentRoles = useMemo(
    () => new Map<string, Role>((staff.data ?? []).map((m) => [m.id, m.role])),
    [staff.data],
  );
  const staffOptions = useMemo(
    () =>
      [...(staff.data ?? [])]
        .map((m) => ({
          value: m.id,
          label: `${m.full_name?.trim() || m.email} (${roleWords(m.role) ?? m.role})`,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [staff.data],
  );

  /** Any filter change starts again at page 1. */
  function change<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setPage(1);
    };
  }

  function goTo(next: number) {
    setPage(next);
    // Keyboard and screen reader users land at the top of the new page.
    headingRef.current?.focus();
  }

  /** The same filters as the list (no paging): every matching row, newest first. */
  async function download(format: ExportFormat) {
    if (inFlight.current) return;
    inFlight.current = true;
    setDownloading(format);
    // What the person typed, even inside the list's 300 ms wait: otherwise the file is the whole log.
    const exportParams: AuditParams = {
      ...params,
      q: liveSearch.length >= SEARCH_MIN ? liveSearch : undefined,
    };
    try {
      await downloadAuditLog(exportParams, format);
      toast.show({
        tone: 'success',
        icon: Download,
        message: format === 'xlsx' ? 'Excel file downloaded.' : 'Spreadsheet downloaded.',
      });
    } catch (error) {
      // A 422 carries a plain sentence from the server ("more than 100,000 changes…").
      const message = isApiError(error, 'VALIDATION_ERROR')
        ? error.message
        : getErrorMessage(error);
      toast.show({ tone: 'danger', message });
    } finally {
      inFlight.current = false;
      setDownloading(null);
    }
  }

  const searchRef = useRef<HTMLInputElement>(null);
  /** "Clear filters" goes away once used: focus moves to the search box (round 3). */
  function clearFilters(event: MouseEvent<HTMLButtonElement>) {
    const active = document.activeElement;
    if (!active || active === document.body || active === event.currentTarget) {
      searchRef.current?.focus();
    }
    setSearch('');
    setActor('');
    setFrom('');
    setTo('');
    setPage(1);
  }

  const data = log.data;
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const shownPage = data?.page ?? page;
  const first = total === 0 ? 0 : (shownPage - 1) * PAGE_SIZE + 1;
  const last = Math.min(total, first + rows.length - 1);
  // "Today" / "Yesterday" are relative to when this page was fetched (render stays pure).
  const now = log.dataUpdatedAt;

  let list;
  if (rangeError) {
    list = <Banner tone="info" text="Fix the dates above to see changes." />;
  } else if (log.isPending && !logLoad.failed) {
    list = (
      <div className="flex flex-col gap-2" aria-busy="true">
        <Skeleton className="h-20 rounded-au" />
        <Skeleton className="h-20 rounded-au" />
        <Skeleton className="h-20 rounded-au" />
      </div>
    );
  } else if (logLoad.failed) {
    list = (
      <Banner
        tone="danger"
        title="We couldn't load the activity log"
        text={getErrorMessage(logLoad.error)}
        action={
          <TryAgainButton
            retry={logLoad}
            failedText="Still couldn't load."
            // The list it refreshes ("Changes"), below the filters (round 4).
            focusTarget={() => headingRef.current}
          />
        }
      />
    );
  } else if (rows.length === 0) {
    list = (
      <EmptyState
        icon={ListChecks}
        title={
          searching
            ? 'Nothing matches your search'
            : filtered
              ? 'Nothing matches these filters'
              : 'No changes yet'
        }
        text={
          searching
            ? 'Check the spelling, or clear the search.'
            : filtered
              ? 'Try other dates or "Everyone".'
              : 'Changes staff make will show up here.'
        }
      />
    );
  } else {
    list = (
      <>
        <Card
          padding="none"
          className={cn('overflow-hidden', log.isPlaceholderData && 'opacity-60')}
        >
          <ol aria-label="Changes, newest first" aria-busy={log.isPlaceholderData}>
            {rows.map((row) => (
              <AuditRow key={row.id} row={row} currentRoles={currentRoles} now={now} />
            ))}
          </ol>
        </Card>
        <nav
          aria-label="Activity log pages"
          className="mt-4 flex flex-wrap items-center justify-between gap-3"
        >
          <p className="text-[0.9375rem] text-slate" aria-live="polite">
            {pageCount === 1
              ? `${count(total)} ${total === 1 ? 'change' : 'changes'}`
              : `Showing ${count(first)}–${count(last)} of ${count(total)}`}
          </p>
          {pageCount > 1 && (
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={ChevronLeft}
                aria-label="Previous page"
                disabled={shownPage <= 1 || log.isPlaceholderData}
                onClick={() => goTo(shownPage - 1)}
              >
                <span className="max-sm:hidden">Previous</span>
              </Button>
              <span className="text-[0.9375rem] text-charcoal tabular-nums">
                Page {count(shownPage)} of {count(pageCount)}
              </span>
              <Button
                variant="secondary"
                size="sm"
                trailingIcon={ChevronRight}
                aria-label="Next page"
                disabled={shownPage >= pageCount || log.isPlaceholderData}
                onClick={() => goTo(shownPage + 1)}
              >
                <span className="max-sm:hidden">Next</span>
              </Button>
            </div>
          )}
        </nav>
      </>
    );
  }

  return (
    <div>
      <PageHeader
        title="Activity log"
        subtitle="Who changed what, and when (India time). Includes students accepting the terms and automatic changes."
        actions={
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

      <EmailProblems />

      <section aria-label="Filters" className="mb-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            ref={searchRef}
            label="Search"
            type="search"
            placeholder="Name, email, court or sport"
            value={search}
            maxLength={SEARCH_MAX}
            onChange={(e) => change(setSearch)(e.target.value)}
            wrapperClassName="sm:col-span-2"
            hint={searchTooShort ? 'Type at least 2 characters to search.' : undefined}
          />
          <Select
            label="Who"
            value={actor}
            onChange={(e) => change(setActor)(e.target.value)}
            options={[{ value: '', label: 'Everyone' }, ...staffOptions]}
            wrapperClassName="sm:col-span-2"
          />
          {/* Half the row on a desktop: in a quarter the date boxes cut off the year. */}
          {/* The range error is said once, under both dates, so neither box moves out of line. */}
          <div role="group" aria-label="Dates" className="min-w-0 sm:col-span-2">
            <div className="grid grid-cols-2 items-start gap-3">
              <Input
                label="From"
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => change(setFrom)(e.target.value)}
                aria-invalid={rangeError ? true : undefined}
                aria-describedby={rangeError ? rangeErrorId : undefined}
              />
              <Input
                label="To"
                type="date"
                value={to}
                onChange={(e) => change(setTo)(e.target.value)}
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
        </div>
        {filtered && (
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        )}
      </section>

      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        Changes
      </h2>
      {list}
    </div>
  );
}
