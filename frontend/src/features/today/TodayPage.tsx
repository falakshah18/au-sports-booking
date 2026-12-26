import { onlineManager } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Radio, RotateCw, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Permission } from '@/auth/permissions';
import { useCan } from '@/auth/useSession';
import {
  Banner,
  Button,
  Chip,
  PageHeader,
  Segmented,
  Sheet,
  Skeleton,
  type SegmentedOption,
} from '@/components/ui';
import { POLL_STAFF_LIVE_MS } from '@/lib/constants';
import { formatDayHeading, formatTime, formatTimeShort } from '@/lib/time';
import { DESKTOP_QUERY, useMediaQuery, WIDE_QUERY } from '@/lib/useMediaQuery';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { FAILING_BACKOFF } from '@/lib/polling';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import {
  boardColumns,
  courtLabel,
  currentColumnIndex,
  firstOpenColumnIndex,
  sameSlot,
  type SelectedSlot,
} from './boardModel';
import { BoardKey, CourtsHoursBoard } from './CourtsHoursBoard';
import { GameList } from './GameList';
import { PlayerSearch } from './PlayerSearch';
import { useServerNow, useTodayBoard } from './queries';
import { RosterPanel, RosterTimeLine, RosterView } from './RosterView';
import { useRosterActions } from './useRosterActions';

type HourTab = 'now' | 'next' | 'later';
type SportFilter = number | 'all';

/** Hours before "Now" shown on the desktop board until "Show earlier times" is pressed. */
const EARLIER_HOURS_SHOWN = 2;

/** Tailwind `sm`: a portrait tablet shows the date line and the player search (raters 22 Dec). */
const TABLET_QUERY = '(min-width: 640px)';

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(() => onChange());
/** Is the device online, as TanStack Query sees it (it pauses polling while offline)? */
function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => onlineManager.isOnline(),
    () => true,
  );
}

/**
 * AD02 / AD11 (desktop) and AM02 / AM03 / AM12 (mobile) — Today, the live view of today's games.
 * Desktop: courts × hours board with a roster panel. Mobile: Now / Next / Later game cards with a
 * bottom-sheet with the booking. One booking is one whole court. Polls every 15 s.
 */
export default function TodayPage() {
  const canManage = useCan(Permission.MANAGE_BOOKINGS);
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const isWide = useMediaQuery(WIDE_QUERY);
  const isTablet = useMediaQuery(TABLET_QUERY);
  const online = useOnline();
  const boardQuery = useTodayBoard();
  const { data: board, isError, dataUpdatedAt, fetchStatus } = boardQuery;
  // Before the skeleton: the notice stays while its "Try again" runs.
  const load = useLoadFailure(boardQuery);
  // Offline, polling pauses silently: say so, instead of "updates every 15 seconds" over old data
  // (raters, 22 Dec 2026).
  const offline = !online || fetchStatus === 'paused';
  // A failing poll is tried less often (lib/polling.ts), and the line under the title says so.
  const pollSeconds = (POLL_STAFF_LIVE_MS * (isError ? FAILING_BACKOFF : 1)) / 1000;
  const nowMs = useServerNow(board?.server_time, dataUpdatedAt);
  const actions = useRosterActions();
  const [sport, setSport] = useState<SportFilter>('all');
  const [selected, setSelected] = useState<SelectedSlot | null>(null);
  const [hourTab, setHourTab] = useState<HourTab>('now');
  const [showEarlier, setShowEarlier] = useState(false);
  /** The board cell that opened the desktop panel: focus returns there when the panel closes. */
  const rosterTrigger = useRef<HTMLElement | null>(null);
  const rosterWasOpen = useRef(false);
  const focusSlot = selected;
  const selectedOnBoard =
    focusSlot !== null &&
    Boolean(
      board?.venues.some(
        (venue) =>
          venue.venue_id === focusSlot.venueId &&
          venue.slots.some((slot) => sameSlot(focusSlot, venue.venue_id, slot.start)),
      ),
    );
  const desktopRosterOpen = isWide && selectedOnBoard;
  useEffect(() => {
    if (!isWide) {
      rosterWasOpen.current = false;
      return;
    }
    if (desktopRosterOpen) {
      rosterWasOpen.current = true;
      return;
    }
    if (!rosterWasOpen.current) return;
    rosterWasOpen.current = false;
    // Only when the close removed the focused control: a click elsewhere keeps its own focus.
    if (document.activeElement === document.body) rosterTrigger.current?.focus();
  }, [isWide, desktopRosterOpen]);

  if (load.failed) {
    return (
      <>
        <PageHeader title="Today" />
        <Banner
          tone="danger"
          title="We couldn't load today's games."
          text="Check your connection and try again."
          action={
            <TryAgainButton leadingIcon={RotateCw} retry={load} failedText="Still couldn't load." />
          }
        />
      </>
    );
  }

  if (!board) return <TodaySkeleton />;

  const sports = [...new Map(board.venues.map((v) => [v.sport_id, v.sport_name])).entries()];
  const courts = sport === 'all' ? board.venues : board.venues.filter((v) => v.sport_id === sport);
  const columns = boardColumns(courts);
  const currentIdx = currentColumnIndex(columns, nowMs);

  const selectedCourt = selected
    ? board.venues.find((v) => v.venue_id === selected.venueId)
    : undefined;
  const selectedSlot = selectedCourt?.slots.find((s) =>
    sameSlot(selected, selectedCourt.venue_id, s.start),
  );
  const roster =
    selectedCourt && selectedSlot
      ? { court: selectedCourt, slot: selectedSlot, nowMs, canManage, actions }
      : null;
  const closeRoster = () => setSelected(null);

  function pickFromSearch(slot: SelectedSlot, from: HTMLInputElement | null) {
    rosterTrigger.current = from;
    const court = board!.venues.find((v) => v.venue_id === slot.venueId);
    if (court && sport !== 'all' && court.sport_id !== sport) setSport('all');
    setShowEarlier(true);
    setSelected(slot);
  }

  const sportChips = (
    <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-wrap lg:px-0">
      <Chip selected={sport === 'all'} onClick={() => setSport('all')}>
        {isDesktop ? 'All courts' : 'All'}
      </Chip>
      {sports.map(([id, name]) => (
        <Chip key={id} selected={sport === id} onClick={() => setSport(id)}>
          {name}
        </Chip>
      ))}
    </div>
  );

  const noGames = board.venues.every((v) => v.slots.every((s) => s.players.length === 0));
  // A failed poll keeps the last data on screen and says so (design: "Couldn't refresh"); so does
  // a paused one while the device is offline.
  const asOfTime =
    board.server_time && Number.isFinite(Date.parse(board.server_time))
      ? board.server_time
      : new Date(dataUpdatedAt).toISOString();
  const staleBanner = offline ? (
    <Banner
      tone="gold"
      icon={WifiOff}
      className="mb-4"
      title="You're offline"
      text={`Showing the games as of ${formatTime(asOfTime)}. They update again when you're back online.`}
    />
  ) : (
    isError && (
      <Banner
        tone="gold"
        className="mb-4"
        title="Couldn't refresh"
        text="Showing the last numbers we got."
        action={
          <TryAgainButton
            leadingIcon={RotateCw}
            retry={load}
            failedText="Still couldn't refresh."
          />
        }
      />
    )
  );
  const emptyDay = noGames && (
    <p className="mb-4 text-slate" role="status">
      No games booked yet today.
    </p>
  );

  const header = (
    <PageHeader
      title="Today"
      subtitle={`${formatDayHeading(board.date)} · ${
        offline ? 'not updating while offline' : `updates every ${pollSeconds} seconds`
      }`}
      actions={
        isDesktop || isTablet ? (
          <PlayerSearch courts={board.venues} onPick={pickFromSearch} />
        ) : undefined
      }
      // Phones have the page title in the app bar; from a portrait tablet up the date line and
      // the player search show too.
      className={isDesktop ? undefined : 'max-sm:sr-only'}
    />
  );

  /* ── Desktop: courts × hours board + roster panel (or dialog when narrow) ── */
  if (isDesktop) {
    const firstOpen = firstOpenColumnIndex(columns, nowMs);
    const folded = Math.max(0, Math.min(firstOpen, columns.length - 1) - EARLIER_HOURS_SHOWN);
    const from = showEarlier ? 0 : folded;
    const visible = columns.slice(from);
    // Only when folding hides an hour: "Hide earlier times" after a search early in the day hid
    // nothing, and the button vanished under focus when pressed (review of #354, round 3).
    const canFold = folded > 0;

    return (
      <>
        {header}
        {staleBanner}
        {emptyDay}
        <div
          className={
            roster && isWide ? 'grid grid-cols-[minmax(0,1fr)_21rem] items-start gap-5' : undefined
          }
        >
          <div className="min-w-0">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              {sportChips}
              {canFold && (
                <Button
                  variant="ghost"
                  size="sm"
                  leadingIcon={showEarlier ? ChevronRight : ChevronLeft}
                  onClick={() => setShowEarlier((v) => !v)}
                >
                  {showEarlier ? 'Hide earlier times' : 'Show earlier times'}
                </Button>
              )}
            </div>
            {courts.length === 0 ? (
              <Banner tone="info" text="No courts are open for this sport today." />
            ) : (
              <CourtsHoursBoard
                courts={courts}
                columns={visible}
                nowStart={currentIdx >= 0 ? columns[currentIdx].start : null}
                nowMs={nowMs}
                selected={selected}
                onSelect={(slot, trigger) => {
                  rosterTrigger.current = trigger ?? null;
                  setSelected(slot);
                }}
              />
            )}
            <BoardKey />
          </div>
          {roster && isWide && (
            <aside className="sticky top-24">
              <RosterPanel {...roster} onClose={closeRoster} />
            </aside>
          )}
        </div>
        {roster && !isWide && (
          <Sheet
            open
            onClose={closeRoster}
            title={courtLabel(roster.court)}
            description={<RosterTimeLine slot={roster.slot} nowMs={nowMs} />}
            closeLabel="Close roster"
          >
            <RosterView {...roster} />
          </Sheet>
        )}
      </>
    );
  }

  /* ── Mobile: Now / Next / Later game cards + bottom-sheet roster ── */
  const nextIdx = currentIdx >= 0 ? currentIdx + 1 : firstOpenColumnIndex(columns, nowMs);
  const hourOptions: SegmentedOption<HourTab>[] = [
    {
      value: 'now',
      label: currentIdx >= 0 ? `Now · ${formatTimeShort(columns[currentIdx].start)}` : 'Now',
      icon: Radio,
    },
    {
      value: 'next',
      label: columns[nextIdx] ? `Next · ${formatTimeShort(columns[nextIdx].start)}` : 'Next',
    },
    { value: 'later', label: 'Later' },
  ];
  const tabColumns =
    hourTab === 'now'
      ? currentIdx >= 0
        ? [columns[currentIdx]]
        : []
      : hourTab === 'next'
        ? columns.slice(nextIdx, nextIdx + 1)
        : columns.slice(nextIdx + 1);
  const emptyText = emptyHourText(
    hourTab,
    columns.length > 0 && nowMs < Date.parse(columns[0].start),
  );

  return (
    <>
      {header}
      {staleBanner}
      {emptyDay}
      <div className="flex flex-col gap-4">
        <Segmented
          options={hourOptions}
          value={hourTab}
          onChange={setHourTab}
          label="Show games for"
          fullWidth
        />
        {sportChips}
        <GameList
          courts={courts}
          columns={tabColumns}
          showHourHeadings={hourTab === 'later'}
          emptyText={emptyText}
          onSelect={setSelected}
        />
      </div>
      {roster && (
        <Sheet
          open
          onClose={closeRoster}
          title={courtLabel(roster.court)}
          description={<RosterTimeLine slot={roster.slot} nowMs={nowMs} />}
          closeLabel="Close roster"
        >
          <RosterView {...roster} />
        </Sheet>
      )}
    </>
  );
}

function emptyHourText(tab: HourTab, beforeOpening: boolean): string {
  if (tab === 'now')
    return beforeOpening ? 'No games yet — the courts open soon' : 'No games right now';
  if (tab === 'next') return 'No more games today';
  return 'Nothing later today';
}

function TodaySkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading today&apos;s games
      </span>
      <Skeleton className="h-9 w-40" />
      <Skeleton className="mt-3 w-72 max-w-full" />
      <div className="mt-6 flex gap-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-11 w-28 rounded-full" />
        ))}
      </div>
      <Skeleton className="mt-4 h-80 rounded-au" />
    </div>
  );
}
