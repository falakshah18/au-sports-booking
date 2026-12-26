import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, CircleCheck, ListChecks, SearchX } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Banner, Button, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getAdminStudent } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { useStaffHomeSummary } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import type { AdminStudent } from '@/lib/api/types';
import { POLL_STAFF_QUEUE_MS } from '@/lib/constants';
import { pollWhileOnline } from '@/lib/polling';
import { toIstDateString } from '@/lib/time';
import { DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { BulkDecisionPanel } from './BulkDecisionPanel';
import { focusWasLost } from './focus';
import { ManagePanel } from './ManagePanel';
import { usePreloadPhotos } from './photos';
import { useFilterCounts, useUserList } from './queries';
import { QueueList } from './QueueList';
import { ReviewPanel } from './ReviewPanel';
import { useDebouncedValue } from './useDebouncedValue';
import {
  NOT_LISTED_MESSAGE,
  PAGE_SIZE,
  paramsFor,
  PHOTOS_DELETED_MESSAGE,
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
  // After a decision or a step the panel is replaced: focus goes to the next student's name, not to
  // the page (WCAG 2.4.3). A student picked in the list keeps focus in the list. A one-off for that
  // student: a later panel (a search, a refetch) never takes focus from where the user is.
  const [focusReviewId, setFocusReviewId] = useState<string | null>(null);
  // No student left after a decision: focus moves to the page heading instead (<main> can't take
  // focus, so focusing it left focus on the page body).
  const [focusTitle, setFocusTitle] = useState(0);
  const [dateSaved, setDateSaved] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Only if focus went with the decided student's panel, never out of the search box.
    if (focusTitle > 0 && focusWasLost()) titleRef.current?.focus();
  }, [focusTitle]);

  // Controls that go away when used (review of #354, round 3), each followed by a focus move that
  // happens only if focus fell to <body> with it: "Stop selecting" or a bulk approve that closes
  // the panel (to "Select several", else the page heading); on phones a list row (to the student
  // it opens) and "All students" (to that student's row in the list).
  const selectSeveralRef = useRef<HTMLButtonElement>(null);
  const [focusAfter, setFocusAfter] = useState<{
    to: 'select-several' | 'student' | 'row';
    n: number;
  } | null>(null);
  const focusNext = (to: 'select-several' | 'student' | 'row') =>
    setFocusAfter((f) => ({ to, n: (f?.n ?? 0) + 1 }));
  useEffect(() => {
    if (!focusAfter || !focusWasLost()) return;
    const target =
      focusAfter.to === 'select-several'
        ? selectSeveralRef.current
        : focusAfter.to === 'student'
          ? (document.getElementById('review-student-name') ??
            document.getElementById('manage-student-name'))
          : document.querySelector<HTMLElement>('section[aria-label="Students"] [aria-current]');
    (target?.isConnected ? target : titleRef.current)?.focus();
  }, [focusAfter]);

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
  // Nothing loaded yet: never say "No one is waiting" or "all caught up" (raters, 22 Dec 2026: it
  // showed while the badge said 22).
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const listLoad = useLoadFailure(
    listQuery,
    JSON.stringify(paramsFor(filter, deferredQuery, page)),
  );
  // Nothing to load while the list has a load error: the waiting queue is the same request on the
  // default view, so it counted as loading during a retry or a poll and swapped the notice for
  // the skeleton (phones: the whole page; round 4, staff-r3-1).
  const loading = !listLoad.failed && (listQuery.isPending || (!queue && waitingQuery.isPending));
  // Once any list has arrived, a new search or filter loads inside the list (its own spinner)
  // instead of swapping the page for a skeleton, which unmounted the search box mid-typing.
  const [listSeen, setListSeen] = useState(false);
  if (!listSeen && listQuery.data) setListSeen(true);

  const isWaitingView = filter === 'waiting';
  const search = searchTerm(deferredQuery);
  const view = `${filter}:${page}`;
  // The student on screen, picked or not. In the waiting view they stay open until the approver
  // moves away or decides: a refetch never swaps another student under their pointer, also when
  // new photos move them to another page, or someone else decides about them.
  const [shown, setShown] = useState<{
    view: string;
    search: string;
    student: AdminStudent;
    /** Their photos' upload time as the list last had it. */
    listedAt: string | null;
  } | null>(null);
  // The last students on a later page were approved or rejected: show the new last page.
  if (page > 1 && listQuery.data && listQuery.data.items.length === 0) {
    const last = Math.max(1, Math.ceil(listQuery.data.total / PAGE_SIZE));
    setPage(last);
    // Nobody moved: the open student stays open on the new page.
    if (shown) setShown({ ...shown, view: `${filter}:${last}` });
  }

  const held = !selecting && shown?.view === view && shown.search === search ? shown : null;
  const picked = students?.find((s) => s.id === selectedId);
  const stillListed = held && students?.find((s) => s.id === held.student.id);
  // Open, but no longer in the list: asked about on their own, as often as the queue is.
  const offList = isWaitingView && held && !picked && !stillListed ? held : null;
  const open = useQuery({
    queryKey: [...queryKeys.admin.usersAll, 'open', offList?.student.id, offList?.listedAt],
    queryFn: () => getAdminStudent(offList!.student.id),
    enabled: offList !== null,
    staleTime: 0,
    refetchInterval: pollWhileOnline(POLL_STAFF_QUEUE_MS),
  });
  const fetched = offList ? open.data : undefined;
  const gone = !offList
    ? null
    : isApiError(open.error, 'NOT_FOUND')
      ? NOT_LISTED_MESSAGE
      : !fetched
        ? null
        : !fetched.id_card_uploaded_at
          ? PHOTOS_DELETED_MESSAGE
          : fetched.verification_status !== 'PENDING'
            ? SOMEONE_ELSE_MESSAGE
            : null;
  // Still waiting with new photos, say: those are shown. Gone: what was on screen stays.
  const offStudent = offList ? (gone ? offList.student : (fetched ?? offList.student)) : null;
  const selected = picked ?? offStudent ?? stillListed ?? students?.[0] ?? null;
  const listed = Boolean(selected && students?.includes(selected));
  if (selecting) {
    // Bulk decisions are their own: afterwards the list's first student opens, as before.
    if (shown) setShown(null);
  } else if (
    selected &&
    (shown?.student !== selected || shown.view !== view || shown.search !== search)
  ) {
    setShown({
      view,
      search,
      student: selected,
      listedAt: listed ? selected.id_card_uploaded_at : (shown?.listedAt ?? null),
    });
  }
  const selectedIndex = listed && selected && students ? students.indexOf(selected) : -1;

  // The focus request is used up once the panel has taken focus (onFocused), and dropped if that
  // student is not the one on screen: it never carries over to a later panel.
  if (focusReviewId !== null && students && selected?.id !== focusReviewId) {
    setFocusReviewId(null);
  }

  // Only the next student's photos are fetched ahead of time, never the whole queue.
  const upNext = isWaitingView ? students?.[selectedIndex + 1] : undefined;
  usePreloadPhotos(upNext?.id, upNext?.id_card_uploaded_at);

  // A saved end date reorders or removes the student, so the date button that had focus can go.
  // Child effects run first: when that button comes back, it has already taken focus again.
  useEffect(() => {
    if (!dateSaved) return;
    if (document.activeElement !== document.body) return;
    (document.getElementById('manage-student-name') ?? titleRef.current)?.focus();
  }, [dateSaved]);

  // Phones: the list and a student are two views of one page. A student opens at the top (not at
  // the list's scroll position), and going back puts the list where it was (raters, 22 Dec 2026).
  const listScroll = useRef(0);

  // The admin's own moves (a row, Previous/Next, a filter, a search, a page, "Select several"),
  // counted when a decision is sent: one that settles after a move must not move the panel on
  // (round 4, staff-r3-4). Counted, not compared with `selectedId`, which goes stale: a search
  // that hides the student picked shows the first match instead, and comparing with it stopped
  // the move after deciding that match, so focus fell to <body> (round 5, staff-r4-1).
  const moves = useRef(0);
  const movesAtDecision = useRef(new Map<string, number>());
  const moved = () => {
    moves.current += 1;
  };
  /** No move by the admin since the decision on this student was sent. */
  function stillOpen(decidedId: string) {
    const at = movesAtDecision.current.get(decidedId);
    return at === undefined || at === moves.current;
  }

  function select(id: string) {
    moved();
    if (!isDesktop) listScroll.current = window.scrollY;
    setSelectedId(id);
    setMobileList(false);
    setFocusReviewId(null);
    if (!isDesktop) focusNext('student');
  }

  function step(delta: number, wrap = false) {
    if (!students || students.length === 0 || !selected) return;
    // From a student who is off the page: to its first (or, going back, its last) student.
    let next = selectedIndex < 0 ? (delta > 0 ? 0 : students.length - 1) : selectedIndex + delta;
    if (wrap) next = (next + students.length) % students.length;
    if (next < 0 || next >= students.length) return;
    moved();
    setSelectedId(students[next].id);
    setFocusReviewId(students[next].id);
  }

  /**
   * After approve/reject the student leaves the queue: open the one after (or before) them. Not
   * when the admin has opened another student meanwhile: the panel jumped to the decided student's
   * neighbour, someone they never picked (round 4, staff-r3-4).
   */
  function openNextAfterDecision(decidedId: string) {
    if (!stillOpen(decidedId)) return;
    if (!students) return;
    const next =
      selectedIndex < 0
        ? (students.find((s) => s.id !== decidedId) ?? null)
        : (students[selectedIndex + 1] ?? students[selectedIndex - 1] ?? null);
    setShown(null);
    setSelectedId(next?.id ?? null);
    if (next) setFocusReviewId(next.id);
    else setFocusTitle((n) => n + 1);
  }

  const subtitle = loading
    ? 'Loading students…'
    : !queue
      ? // The list failed to load: it is not known who is waiting (round 4).
        "Couldn't check who is waiting"
      : waitingCount === 0
        ? 'No one is waiting right now'
        : `${waitingCount} student${waitingCount === 1 ? '' : 's'} waiting${
            oldest && nowMs !== null ? ` · oldest sent ${waitedLong(oldest, nowMs)} ago` : ''
          }`;

  const bulkButton =
    waitingCount >= 2 && !selecting ? (
      <Button
        ref={selectSeveralRef}
        variant="secondary"
        leadingIcon={ListChecks}
        onClick={() => {
          moved();
          setSelecting(true);
        }}
      >
        Select several
      </Button>
    ) : undefined;

  const emptyState = (framed?: boolean, className?: string) =>
    searchTerm(deferredQuery) !== '' ? (
      <EmptyState
        icon={SearchX}
        title="No students match your search"
        text="Check the spelling, or search by University email."
        framed={framed}
        className={className}
      />
    ) : isWaitingView ? (
      <EmptyState
        icon={CircleCheck}
        title="No IDs waiting — you're all caught up"
        text="New students show up here as soon as they send their ID photos."
        framed={framed}
        className={className}
      />
    ) : (
      <EmptyState
        title="No students here"
        text="Pick another filter to see more students."
        framed={framed}
        className={className}
      />
    );
  // Inside the list's card: framed, with the card's 12 px padding, so the words line up with the
  // search box (they sat flush with the card border; raters 22 Dec).
  const emptyList = emptyState(true, 'px-3 pt-4');
  // A refused search (or any failed load) is said as it is, never as "No students match". A failed
  // refresh of a list already on screen keeps the list (queries run with networkMode 'always').
  const listError = listLoad.failed ? (
    <div className="p-3">
      <Banner
        tone="danger"
        title="We couldn't load the students"
        text={getErrorMessage(listLoad.error)}
        action={<TryAgainButton retry={listLoad} failedText="Still couldn't load." />}
      />
    </div>
  ) : null;

  const list = (
    <QueueList
      filter={filter}
      onFilter={(f) => {
        moved();
        setFilter(f);
        setPage(1);
        setSelectedId(null);
        setFocusReviewId(null);
        // Phones: a list in use stays on screen when its results arrive (it flipped to the first
        // student, unmounting the chip or the search box under the user's thumb).
        if (!isDesktop) setMobileList(true);
      }}
      counts={counts}
      query={query}
      onQuery={(q) => {
        moved();
        setQuery(q);
        setPage(1);
        setFocusReviewId(null);
        if (!isDesktop) setMobileList(true);
      }}
      students={students}
      page={page}
      pageSize={PAGE_SIZE}
      total={total}
      onPage={(p) => {
        moved();
        setPage(p);
        setSelectedId(null);
        setFocusReviewId(null);
        if (!isDesktop) setMobileList(true);
      }}
      loading={listQuery.isPending && !listLoad.failed}
      selectedId={selected?.id ?? null}
      onSelect={select}
      nowMs={nowMs}
      // Desktop: the panel beside the list already says why it is empty (said once, not twice).
      empty={listError ?? (isDesktop ? null : emptyList)}
    />
  );

  const layout = isDesktop ? 'desktop' : 'mobile';
  const detail = selected ? (
    isWaitingView && (offList !== null || selected.verification_status === 'PENDING') ? (
      <ReviewPanel
        key={selected.id}
        student={selected}
        index={selectedIndex < 0 ? null : (page - 1) * PAGE_SIZE + selectedIndex}
        gone={gone}
        onMoveOn={
          students?.some((s) => s.id !== selected.id)
            ? () => {
                movesAtDecision.current.delete(selected.id);
                openNextAfterDecision(selected.id);
              }
            : undefined
        }
        total={total}
        layout={layout}
        nowMs={nowMs}
        today={today}
        onPrevious={() => step(-1)}
        onNext={() => step(1, !isDesktop)}
        onDeciding={(id) => movesAtDecision.current.set(id, moves.current)}
        onDecided={() => openNextAfterDecision(selected.id)}
        onKeep={() => {
          if (stillOpen(selected.id)) setSelectedId(selected.id);
        }}
        focusOnMount={focusReviewId === selected.id}
        onFocused={() => setFocusReviewId(null)}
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
      onClose={() => {
        setSelecting(false);
        focusNext('select-several');
      }}
    />
  );

  /* ── Desktop: list | review panel ── */
  if (isDesktop) {
    const reviewing = !selecting && detail && isWaitingView;
    return (
      <>
        <PageHeader
          title="ID checks"
          titleRef={titleRef}
          subtitle={subtitle}
          actions={bulkButton}
        />
        {/* 25 list rows sit before the panel in the tab order: one stop jumps past them. */}
        {reviewing && (
          <button
            type="button"
            onClick={() => document.getElementById('review-student-name')?.focus()}
            className="sr-only mb-3 rounded-au bg-white px-3 py-2 font-semibold text-au-red focus:not-sr-only focus:inline-block"
          >
            Skip to the student under review
          </button>
        )}
        <div className="grid grid-cols-[min(18rem,30vw)_minmax(0,1fr)] items-start gap-5 xl:grid-cols-[min(21rem,35vw)_minmax(0,1fr)]">
          {list}
          <div className="min-w-0">
            {selecting ? (
              bulkPanel
            ) : detail ? (
              detail
            ) : loading ? (
              <ReviewSkeleton />
            ) : listError ? null : (
              <div className="rounded-au border border-line bg-white">{emptyState(true)}</div>
            )}
          </div>
        </div>
      </>
    );
  }

  /* ── Mobile: one student at a time, or the list ── */
  if (selecting) return bulkPanel;

  // Until the first page arrives the page can't know whether to show the list or a student, so it
  // shows neither (the list used to flash, then flip to a student under the user's thumb). Only
  // the first load: later loads keep the list and its search box mounted.
  if (loading && !mobileList && !listSeen) {
    return (
      <>
        <PageHeader title="ID checks" subtitle={subtitle} className="sr-only" />
        <ReviewSkeleton />
      </>
    );
  }

  return (
    <MobileView
      showList={mobileList || !detail}
      listScroll={listScroll}
      subtitle={subtitle}
      bulkButton={bulkButton}
      list={list}
      detail={detail}
      showBulkLink={Boolean(isWaitingView && bulkButton)}
      onShowList={() => {
        setMobileList(true);
        focusNext('row');
      }}
      onSelectSeveral={() => {
        moved();
        setSelecting(true);
      }}
      selectSeveralRef={selectSeveralRef}
      titleRef={titleRef}
    />
  );
}

function ReviewSkeleton() {
  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-4 rounded-au border border-line bg-white p-5"
    >
      <span className="sr-only" role="status">
        Loading students
      </span>
      <div className="flex items-center gap-3">
        <Skeleton className="size-14 rounded-full" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-6 w-48 max-w-full" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
      </div>
      <div className="grid max-w-md grid-cols-2 gap-4">
        <Skeleton className="h-40 rounded-au" />
        <Skeleton className="h-40 rounded-au" />
      </div>
    </div>
  );
}

interface MobileViewProps {
  showList: boolean;
  listScroll: { current: number };
  subtitle: string;
  bulkButton: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  showBulkLink: boolean;
  onShowList: () => void;
  onSelectSeveral: () => void;
  selectSeveralRef: RefObject<HTMLButtonElement | null>;
  /** The page heading: focus goes there when a saved end date removes the focused button. */
  titleRef: RefObject<HTMLHeadingElement | null>;
}

/** Phones: the list, or one student. A student opens at the top; the list comes back where it was. */
function MobileView({
  showList,
  listScroll,
  subtitle,
  bulkButton,
  list,
  detail,
  showBulkLink,
  onShowList,
  onSelectSeveral,
  selectSeveralRef,
  titleRef,
}: MobileViewProps) {
  useEffect(() => {
    (document.scrollingElement ?? document.documentElement).scrollTop = showList
      ? listScroll.current
      : 0;
  }, [showList, listScroll]);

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
            {/* -mx-4: the ghost buttons' 16 px padding, so their icons sit on the content edge. */}
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={ChevronLeft}
              className="-ml-4"
              onClick={onShowList}
            >
              All students
            </Button>
            {showBulkLink && (
              <Button
                ref={selectSeveralRef}
                variant="ghost"
                size="sm"
                leadingIcon={ListChecks}
                className="-mr-4"
                onClick={onSelectSeveral}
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
