import { ChevronLeft, CircleCheck, ListChecks, SearchX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, PageHeader, useToast } from '@/components/ui';
import { getAdminStudent } from '@/lib/api/endpoints';
import { useStaffHomeSummary } from '@/lib/api/queries';
import { toIstDateString } from '@/lib/time';
import { DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { BulkDecisionPanel } from './BulkDecisionPanel';
import { ManagePanel } from './ManagePanel';
import { usePreloadPhotos } from './photos';
import { useFilterCounts, useUserList } from './queries';
import { QueueList } from './QueueList';
import { ReviewPanel } from './ReviewPanel';
import { useDebouncedValue } from './useDebouncedValue';
import {
  PAGE_SIZE,
  paramsFor,
  searchTerm,
  SOMEONE_ELSE_MESSAGE,
  waitedLong,
  type FilterId,
} from './verificationModel';

/**
 * AD03 (desktop), AM04–AM06 (mobile) — ID checks.
 * Desktop: student list (search + status chips) beside the review panel; keyboard A / R / →.
 * Mobile: one waiting student at a time with sticky Reject… / Approve; a list for everything else.
 * "Select several" switches to select mode (approve everyone ticked; rejecting is one student at a time). Other statuses can
 * have their end date set or extended, be revoked and have their photos deleted.
 */
export default function VerificationsPage() {
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const [filter, setFilter] = useState<FilterId>('waiting');
  const [query, setQuery] = useState('');
  const deferredQuery = useDebouncedValue(query);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [mobileList, setMobileList] = useState(false);
  const [dateSaved, setDateSaved] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Server clock for "waited 5 h" and the earliest end date (the Home summary is polled anyway).
  const { data: summary } = useStaffHomeSummary();
  const nowMs = summary ? Date.parse(summary.server_time) : null;
  const today = summary ? toIstDateString(summary.server_time) : undefined;

  const counts = useFilterCounts(deferredQuery);
  // First page of the waiting queue: the students "Select several" offers.
  const waitingQuery = useUserList(paramsFor('waiting', ''));
  const listQuery = useUserList(paramsFor(filter, deferredQuery, page));
  const students = listQuery.data?.items;
  const total = listQuery.data?.total ?? 0;
  const waiting = waitingQuery.data?.items ?? [];
  // Every list response carries the waiting-queue header, whatever the filter.
  const queue = waitingQuery.data ?? listQuery.data;
  const waitingCount = queue?.waiting_count ?? 0;
  const oldest = queue?.oldest_waiting_since ?? null;

  // The last students on a later page were approved or rejected: show the new last page.
  if (page > 1 && listQuery.data && listQuery.data.items.length === 0) {
    setPage(Math.max(1, Math.ceil(listQuery.data.total / PAGE_SIZE)));
  }

  const selected = students?.find((s) => s.id === selectedId) ?? students?.[0] ?? null;
  const selectedIndex = selected && students ? students.indexOf(selected) : -1;
  const isWaitingView = filter === 'waiting';

  // Only the next student's photos are fetched ahead of time, never the whole queue.
  usePreloadPhotos(isWaitingView ? students?.[selectedIndex + 1]?.id : null);

  // A saved end date reorders or removes the student, so the date button that had focus can go.
  // Child effects run first: when that button comes back, it has already taken focus again.
  useEffect(() => {
    if (!dateSaved) return;
    if (document.activeElement !== document.body) return;
    (document.getElementById('manage-student-name') ?? titleRef.current)?.focus();
  }, [dateSaved]);

  // The student on screen left this page of the queue without us deciding: if someone else
  // approved or rejected them (seen on a refetch), say so once; the panel already shows the next
  // student. The one on screen may be the default first student, not only a clicked one. Leaving
  // the page does not prove a decision (they may just have moved to the previous page, or sent
  // new photos), so their status is checked first.
  const toast = useToast();
  const ownDecisions = useRef(new Set<string>());
  const notified = useRef<string | null>(null);
  const view = `${filter}:${page}`;
  const onScreen = useRef<{ id: string; view: string } | null>(null);
  const selectedStudentId = selected?.id ?? null;
  useEffect(() => {
    const previous = onScreen.current;
    if (students) {
      onScreen.current = selectedStudentId ? { id: selectedStudentId, view } : null;
    }
    if (!isWaitingView || !students || !previous || previous.view !== view) return;
    const { id } = previous;
    if (students.some((s) => s.id === id)) return;
    if (ownDecisions.current.has(id) || notified.current === id) return;
    notified.current = id;
    getAdminStudent(id).then(
      (student) => {
        if (student.verification_status !== 'PENDING') {
          toast.show({ message: SOMEONE_ELSE_MESSAGE, tone: 'danger' });
        }
      },
      () => {
        // Gone altogether (404) or unreachable: nothing to tell.
      },
    );
  }, [isWaitingView, students, selectedStudentId, view, toast]);

  function select(id: string) {
    setSelectedId(id);
    setMobileList(false);
  }

  function step(delta: number, wrap = false) {
    if (!students || students.length === 0 || selectedIndex < 0) return;
    let next = selectedIndex + delta;
    if (wrap) next = (next + students.length) % students.length;
    if (next < 0 || next >= students.length) return;
    setSelectedId(students[next].id);
  }

  /** After approve/reject the student leaves the queue: open the one after (or before) them. */
  function openNextAfterDecision() {
    if (!students || selectedIndex < 0) return;
    const next = students[selectedIndex + 1] ?? students[selectedIndex - 1] ?? null;
    setSelectedId(next?.id ?? null);
  }

  const subtitle =
    waitingCount === 0
      ? 'No one is waiting right now'
      : `${waitingCount} student${waitingCount === 1 ? '' : 's'} waiting${
          oldest && nowMs !== null ? ` · oldest sent ${waitedLong(oldest, nowMs)} ago` : ''
        }`;

  const bulkButton =
    waitingCount >= 2 && !selecting ? (
      <Button variant="secondary" leadingIcon={ListChecks} onClick={() => setSelecting(true)}>
        Select several
      </Button>
    ) : undefined;

  const emptyState = (framed?: boolean) =>
    searchTerm(deferredQuery) !== '' ? (
      <EmptyState
        icon={SearchX}
        title="No students match your search"
        text="Check the spelling, or search by University email."
        framed={framed}
      />
    ) : isWaitingView ? (
      <EmptyState
        icon={CircleCheck}
        title="No IDs waiting — you're all caught up"
        text="New students show up here as soon as they send their ID photos."
        framed={framed}
      />
    ) : (
      <EmptyState
        title="No students here"
        text="Pick another filter to see more students."
        framed={framed}
      />
    );
  const emptyList = emptyState();

  const list = (
    <QueueList
      filter={filter}
      onFilter={(f) => {
        setFilter(f);
        setPage(1);
        setSelectedId(null);
      }}
      counts={counts}
      query={query}
      onQuery={(q) => {
        setQuery(q);
        setPage(1);
      }}
      students={students}
      page={page}
      pageSize={PAGE_SIZE}
      total={total}
      onPage={(p) => {
        setPage(p);
        setSelectedId(null);
      }}
      loading={listQuery.isPending}
      selectedId={selected?.id ?? null}
      onSelect={select}
      nowMs={nowMs}
      empty={
        // Desktop says it once, in the panel beside the list; two copies read as two problems.
        isDesktop ? null : emptyList
      }
    />
  );

  const layout = isDesktop ? 'desktop' : 'mobile';
  const detail = selected ? (
    isWaitingView && selected.verification_status === 'PENDING' ? (
      <ReviewPanel
        key={selected.id}
        student={selected}
        index={(page - 1) * PAGE_SIZE + selectedIndex}
        total={total}
        layout={layout}
        nowMs={nowMs}
        today={today}
        onPrevious={() => step(-1)}
        onNext={() => step(1, !isDesktop)}
        onDeciding={(id) => ownDecisions.current.add(id)}
        onDecided={openNextAfterDecision}
        onKeep={() => setSelectedId(selected.id)}
      />
    ) : (
      <ManagePanel
        key={selected.id}
        student={selected}
        today={today}
        layout={layout}
        onDateSaved={() => setDateSaved((count) => count + 1)}
      />
    )
  ) : null;

  const bulkPanel = (
    <BulkDecisionPanel
      students={waiting}
      today={today}
      layout={layout}
      onClose={() => setSelecting(false)}
      onDeciding={(ids) => ids.forEach((id) => ownDecisions.current.add(id))}
    />
  );

  /* ── Desktop: list | review panel ── */
  if (isDesktop) {
    return (
      <>
        <PageHeader
          title="ID checks"
          titleRef={titleRef}
          subtitle={subtitle}
          actions={bulkButton}
        />
        <div className="grid grid-cols-[min(18rem,30vw)_minmax(0,1fr)] items-start gap-5 xl:grid-cols-[min(21rem,35vw)_minmax(0,1fr)]">
          {list}
          <div className="min-w-0">
            {selecting ? (
              bulkPanel
            ) : detail ? (
              detail
            ) : (
              <div className="rounded-au border border-line bg-white">{emptyState(true)}</div>
            )}
          </div>
        </div>
      </>
    );
  }

  /* ── Mobile: one student at a time, or the list ── */
  if (selecting) return bulkPanel;

  const showList = mobileList || !detail;
  return (
    <>
      <PageHeader
        title="ID checks"
        titleRef={titleRef}
        subtitle={subtitle}
        actions={showList ? bulkButton : undefined}
        className={showList ? undefined : 'sr-only'}
      />
      {showList ? (
        list
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={ChevronLeft}
              className="-ml-3"
              onClick={() => setMobileList(true)}
            >
              All students
            </Button>
            {isWaitingView && bulkButton && (
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={ListChecks}
                onClick={() => setSelecting(true)}
              >
                Select several
              </Button>
            )}
          </div>
          {detail}
        </>
      )}
    </>
  );
}
