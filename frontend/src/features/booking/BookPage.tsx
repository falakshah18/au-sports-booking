import { CalendarX2, CircleAlert, CircleCheck, Undo2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { STAGE_HOME, studentStage } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { sportMeta } from '@/components/brand/sportMeta';
import { Banner, Button, ButtonLink, EmptyState, Skeleton, useToast } from '@/components/ui';
import {
  couldntRefresh,
  getErrorMessage,
  queryKeys,
  isApiError,
  useCancelBooking,
  useCreateBooking,
  useMyBookings,
  useQuota,
  useSlots,
  useRetryAfter,
  useSports,
} from '@/lib/api';
import type { BookableSport, Booking, CourtSlots, IsoDate, Slot } from '@/lib/api/types';
import { formatTime, toIstDateString } from '@/lib/time';
import { BookingRail } from './BookingRail';
import { BookingSuccess } from './BookingSuccess';
import {
  bookingErrorNotice,
  cancelErrorMessage,
  bookingHint,
  closedText,
  courtNoun,
  findSlot,
  firstFreeHour,
  freeCount,
  hourGroups,
  isBookable,
  LINK_GONE,
  linkNotice,
  parseDateParam,
  parseDeepLink,
  parseSportParam,
  quotaFor,
  slotKey,
  takenNotice,
  undoWindowMs,
  venueWhen,
  whenPhrase,
  type Notice,
} from './bookingUtils';
import { ConfirmBookingSheet } from './ConfirmBookingSheet';
import { CourtsTimesBoard } from './CourtsTimesBoard';
import { DayStrip } from './DayStrip';
import { HourList } from './HourList';
import { useIsDesktop, useServerNow } from './hooks';
import { NoticeBanner } from './NoticeBanner';
import { SlotsReadOnlyContext } from './slotsReadOnly';
import { QuotaLine } from './QuotaCard';
import { SportChips } from './SportChips';

/** A "Change" link in the confirm sheet names the control that gets focus back. */
type ChangeField = 'sport' | 'court' | 'day' | 'time';

const NO_SPORTS: BookableSport[] = [];

/**
 * S05–S08 (mobile) and SD01–SD02 (desktop) — Book a court, in AU Native (handoff SPEC §5).
 * Top to bottom: the quota line, the title, the day strip, the sport chips, the venue header and
 * the time list (phones: hours that open in place; desktop: the courts × times board). The grid
 * for one sport and day is polled every 15 s. Tap a free court → confirm sheet → "You're in!"
 * with Invite friends and a 3-minute Undo toast. `409 SLOT_FULL` keeps the student on this screen
 * with a banner and a fresh grid. `/book?sport=&venue=&start=` (Invite friends) selects the sport,
 * highlights and focuses the slot, or says why it can't be booked. It never books automatically.
 * Students who aren't approved see the same grid read-only, with a banner to their status page.
 */
export default function BookPage() {
  const { me } = useSession();
  const settings = me?.settings;
  const stage = me ? studentStage(me) : 'approved';
  const readOnly = stage !== 'approved';
  const isDesktop = useIsDesktop();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const link = parseDeepLink(searchParams);

  const sportsQuery = useSports();
  const sports = sportsQuery.data ?? NO_SPORTS;
  const sport = sports.find((s) => s.id === parseSportParam(searchParams)) ?? sports[0];
  const sportId = sport?.id;

  // Day on screen: today, the day of an Invite friends link (when the booking window allows), or
  // `?date=` ("Book another time" from My bookings) when it is inside the booking window.
  const [viewDate, setViewDate] = useState<IsoDate | undefined>(() => {
    if (link) return link.date;
    const today = toIstDateString();
    const date = parseDateParam(searchParams, today, settings?.advance_booking_days ?? 0);
    return date === today ? undefined : date;
  });
  const slotsQuery = useSlots(sportId, viewDate);
  const quotaQuery = useQuota(viewDate);
  const myBookingsQuery = useMyBookings();
  const grid = slotsQuery.data;
  const courts = grid?.venues ?? [];
  const serverNow = useServerNow(grid?.server_time, slotsQuery.dataUpdatedAt);
  const today = grid ? toIstDateString(grid.server_time) : undefined;
  const gridDate = grid?.date;
  // The grid on screen belongs to the sport and day asked for (not the previous one kept while
  // the next loads).
  const gridIsCurrent =
    !!grid && grid.sport_id === sportId && (viewDate === undefined || grid.date === viewDate);
  const gridKey = grid && gridIsCurrent ? `${grid.sport_id}|${grid.date}` : null;
  const queryClient = useQueryClient();
  const shownDate = useRef(gridDate);
  useEffect(() => {
    // The grid moved to another day (a poll after IST midnight): quota and My bookings are not
    // polled, so fetch them again for the new day instead of showing yesterday's counts.
    if (gridDate && shownDate.current && shownDate.current !== gridDate) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.quota.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myBookings });
    }
    if (gridDate) shownDate.current = gridDate;
  }, [gridDate, queryClient]);
  // 404 from GET /slots: the sport was closed since GET /sports was cached. Fetch the sports again
  // so its chip goes and another sport is shown, instead of a stale grid that can't refresh.
  const sportGone = isApiError(slotsQuery.error, 'NOT_FOUND');
  useEffect(() => {
    if (sportGone) void queryClient.invalidateQueries({ queryKey: queryKeys.sports });
  }, [sportGone, queryClient]);
  const when = whenPhrase(gridDate, today);
  const quota = quotaFor(
    quotaQuery.data,
    sportId,
    courts.map((court) => court.venue_id),
  );

  const createBooking = useCreateBooking();
  const cancelBooking = useCancelBooking();
  // A double-click lands both clicks before the button re-renders as busy; these refs make the
  // second one a no-op so the student never sees the duplicate request's 409/400 (#86).
  const bookingInFlight = useRef(false);
  const undoInFlight = useRef(false);
  // 429: "Book the court" comes back after Retry-After seconds (default 5).
  const bookingCoolingDown = useRetryAfter(createBooking.error);
  const [selection, setSelection] = useState<{ venueId: number; start: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  // The open hour of the time list, for one sport and day (`key`). On a new grid it starts at the
  // first hour that still has a free court.
  const [openHour, setOpenHour] = useState<{ key: string; start: string | null } | null>(null);
  const [success, setSuccess] = useState<{
    booking: Booking;
    /** Bookings left that day after this one, and the daily limit (for "You're in!"). */
    remaining: number | null;
    limit: number | null;
  } | null>(null);
  const [handledLink, setHandledLink] = useState<string | null>(null);
  // "Change" in the confirm sheet: the control to focus once the sheet has closed (and put focus
  // back on its opener), then cleared.
  const pendingFocus = useRef<{ field: ChangeField; key: string | null } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const dayStripRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const timesRef = useRef<HTMLDivElement>(null);

  if (gridKey && openHour?.key !== gridKey) {
    setOpenHour({ key: gridKey, start: firstFreeHour(hourGroups(courts)) });
  }
  const openStart = gridKey && openHour?.key === gridKey ? openHour.start : null;

  /* Invite friends deep link: resolved once, as soon as the right grid is on screen. */
  if (link && handledLink !== link.key) {
    if (sportsQuery.isSuccess && !sports.some((s) => s.id === link.sportId)) {
      setHandledLink(link.key);
      setNotice({
        id: 'link-sport',
        source: 'link',
        tone: 'warn',
        title: "That sport isn't open for booking right now",
        text: 'Pick another sport below.',
      });
    } else if (viewDate && slotsQuery.isError && isApiError(slotsQuery.error, 'INVALID_WINDOW')) {
      setHandledLink(link.key);
      setViewDate(undefined);
      setNotice({ id: 'link-date', source: 'link', tone: 'info', title: LINK_GONE });
    } else if (grid && grid.sport_id === link.sportId && grid.date === link.date) {
      setHandledLink(link.key);
      const found = findSlot(grid, link.venueId, link.start);
      if (!found) {
        setNotice({
          id: `link-missing-${link.key}`,
          source: 'link',
          tone: 'info',
          title: LINK_GONE,
        });
      } else {
        setHighlightKey(slotKey(found.court.venue_id, found.slot.start));
        if (found.slot.state === 'past') {
          setShowEarlier(true);
        } else {
          setOpenHour({ key: `${grid.sport_id}|${grid.date}`, start: found.slot.start });
        }
        const why = linkNotice(found.court, found.slot, quota);
        setNotice(why);
      }
    }
  }

  const selected = selection ? findSlot(grid, selection.venueId, selection.start) : null;
  const selectedKey = selected ? slotKey(selected.court.venue_id, selected.slot.start) : null;

  // The 15 s poll shows someone else booked the court in the open sheet: close it and say so
  // above the grid (the same words as a 409 SLOT_FULL), so the student picks again.
  if (selected && selected.slot.state === 'full' && !createBooking.isPending) {
    setSelection(null);
    setNotice(takenNotice(selected.court, selected.slot));
  }

  useEffect(() => {
    const request = pendingFocus.current;
    if (!request) return;
    pendingFocus.current = null;
    const pressed = (container: HTMLElement | null) =>
      container?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    const cell = request.key
      ? document.querySelector<HTMLElement>(`[data-slot-key="${request.key}"] button`)
      : null;
    let target: HTMLElement | null | undefined;
    if (request.field === 'sport') target = pressed(chipsRef.current);
    else if (request.field === 'day') target = pressed(dayStripRef.current);
    else if (request.field === 'time')
      target =
        timesRef.current?.querySelector<HTMLElement>('[data-open] > button[aria-expanded]') ?? cell;
    else target = cell;
    target?.focus();
  }, [focusTick]);

  /** Drop `venue` / `start` once the link has done its job (keeps `?sport=`). */
  function clearLinkParams() {
    if (!searchParams.has('venue') && !searchParams.has('start') && !searchParams.has('date'))
      return;
    setSearchParams(sportId ? { sport: String(sportId) } : {}, { replace: true });
  }

  function selectSport(id: number) {
    setSearchParams({ sport: String(id) }, { replace: true });
    setSelection(null);
    setNotice(null);
    setHighlightKey(null);
    setShowEarlier(false);
  }

  function selectDay(date: IsoDate) {
    setViewDate(date === today ? undefined : date);
    setSelection(null);
    setNotice(null);
    setHighlightKey(null);
    setShowEarlier(false);
    clearLinkParams();
  }

  function pickSlot(court: CourtSlots, slot: Slot) {
    if (slot.state === 'mine') {
      void navigate('/my-bookings');
      return;
    }
    if (readOnly || !isBookable(slot.state) || grid?.sport_id !== sportId) return;
    createBooking.reset();
    setSelection({ venueId: court.venue_id, start: slot.start });
    setNotice(null);
    setHighlightKey(null);
    clearLinkParams();
  }

  function closeSheet() {
    setSelection(null);
    createBooking.reset();
    clearLinkParams();
  }

  /** "Change" in the confirm sheet: close it and put focus on the control it names. */
  function changeFromSheet(field: ChangeField) {
    pendingFocus.current = { field, key: selectedKey };
    closeSheet();
    setFocusTick((tick) => tick + 1);
  }

  async function undo(booking: Booking) {
    if (undoInFlight.current) return;
    undoInFlight.current = true;
    try {
      await cancelBooking.mutateAsync({ bookingId: booking.id });
      toast.show({ message: 'Booking undone. The court is free again.', icon: Undo2 });
      setSuccess((current) => (current?.booking.id === booking.id ? null : current));
    } catch (error) {
      toast.show({ message: cancelErrorMessage(error), icon: CircleAlert, tone: 'danger' });
    } finally {
      undoInFlight.current = false;
    }
  }

  function showUndoToast(booking: Booking) {
    const ms = undoWindowMs(booking);
    if (!settings?.enable_self_cancellation || ms <= 0) return;
    toast.show({
      id: 'booking-undo',
      message: `Booked. Undo within ${Math.max(1, Math.round(ms / 60_000))} min`,
      icon: CircleCheck,
      duration: ms,
      action: { label: 'Undo', onClick: () => void undo(booking) },
    });
  }

  function confirmBooking() {
    if (!selected || bookingInFlight.current) return;
    bookingInFlight.current = true;
    const { court, slot } = selected;
    const remainingAfter = quota ? Math.max(0, quota.remaining - 1) : null;
    const limit = quota?.limit ?? null;
    createBooking.mutate(
      { venue_id: court.venue_id, start_time: slot.start, end_time: slot.end },
      {
        onSuccess: (booking) => {
          setSelection(null);
          setNotice(null);
          setHighlightKey(null);
          setSuccess({ booking, remaining: remainingAfter, limit });
          clearLinkParams();
          showUndoToast(booking);
        },
        onError: (error) => {
          // SLOT_FULL & co.: close, explain above the grid, stay here (the grid is refetched by
          // useCreateBooking). Other errors stay in the sheet so the student can retry.
          const why = bookingErrorNotice(error, court, slot);
          if (!why) return;
          setSelection(null);
          setNotice(why);
          clearLinkParams();
        },
        onSettled: () => {
          bookingInFlight.current = false;
        },
      },
    );
  }

  if (success) {
    return (
      <BookingSuccess
        booking={success.booking}
        today={today}
        remainingToday={success.remaining}
        dailyLimit={success.limit}
        onDone={() => setSuccess(null)}
      />
    );
  }

  /* ── Page ─────────────────────────────────────────────────────────────── */

  // Today from the server's clock once the grid is in; the device's IST date until then.
  const stripToday = today ?? toIstDateString();
  // The sport of the grid on screen (the previous sport's grid stays while the next one loads).
  const gridSport = grid ? (sports.find((s) => s.id === grid.sport_id) ?? sport) : undefined;

  let body: ReactNode;
  if (sportsQuery.isPending) {
    body = <GridSkeleton />;
  } else if (sportsQuery.isError) {
    body = (
      <Banner
        tone="danger"
        title="We couldn't load the sports."
        text={getErrorMessage(sportsQuery.error)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void sportsQuery.refetch()}>
            Try again
          </Button>
        }
      />
    );
  } else if (!sport) {
    body = (
      <EmptyState
        icon={CalendarX2}
        title="No courts are open for booking today."
        text="Please check again later."
      />
    );
  } else if (!grid && slotsQuery.isError) {
    body = (
      <Banner
        tone="danger"
        title="We couldn't load the times."
        text={getErrorMessage(slotsQuery.error)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void slotsQuery.refetch()}>
            Try again
          </Button>
        }
      />
    );
  } else if (!grid) {
    body = <GridSkeleton />;
  } else if (courts.length === 0) {
    body = (
      <EmptyState
        icon={CalendarX2}
        title="No courts are open for booking today."
        text="Try another sport, or check again later."
      />
    );
  } else if (isDesktop) {
    body = (
      <CourtsTimesBoard
        courts={courts}
        sportName={sport.name}
        showEarlier={showEarlier}
        onToggleEarlier={() => setShowEarlier((value) => !value)}
        selectedKey={selectedKey}
        highlightKey={highlightKey}
        onPick={pickSlot}
      />
    );
  } else {
    body = (
      <HourList
        ref={timesRef}
        courts={courts}
        openStart={openStart}
        onOpenChange={(start) => gridKey && setOpenHour({ key: gridKey, start })}
        showEarlier={showEarlier}
        onToggleEarlier={() => setShowEarlier((value) => !value)}
        selectedKey={selectedKey}
        highlightKey={highlightKey}
        onPick={pickSlot}
      />
    );
  }

  const controls = (
    <>
      <DayStrip
        ref={dayStripRef}
        today={stripToday}
        selected={viewDate ?? stripToday}
        advanceDays={settings?.advance_booking_days ?? 0}
        onSelect={selectDay}
      />
      <div ref={chipsRef}>
        <SportChips
          sports={sports}
          selectedId={sportId}
          onSelect={selectSport}
          loading={sportsQuery.isPending}
        />
      </div>
      {readOnly && (
        <Banner
          tone="info"
          className="mt-4 mb-1"
          title={
            stage === 'pending'
              ? "Your ID check isn't finished yet"
              : "You can't book until your ID check is sorted"
          }
          text="You can look at the times, but booking opens once your ID is approved."
          action={
            <ButtonLink to={STAGE_HOME[stage]} size="sm" variant="secondary">
              See my status
            </ButtonLink>
          }
        />
      )}
      {notice && (
        <NoticeBanner
          key={notice.id}
          notice={notice}
          text={closedText(notice, grid)}
          onDismiss={() => {
            setNotice(null);
            clearLinkParams();
          }}
        />
      )}
      {couldntRefresh(slotsQuery) && grid && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center gap-x-3 text-[0.9375rem] text-amber"
        >
          <span>Couldn&apos;t refresh — showing times from {formatTime(grid.server_time)}</span>
          <Button size="sm" variant="secondary" onClick={() => void slotsQuery.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {gridSport && courts.length > 0 && (
        <VenueHeader
          sportName={gridSport.name}
          courts={courts}
          when={venueWhen(courts, gridDate, today)}
        />
      )}
      {isDesktop && courts.length > 0 && (
        <p className="mb-3 text-[0.9375rem] text-slate">{bookingHint(true)}</p>
      )}
      <div className={grid && courts.length > 0 ? undefined : 'mt-4'}>{body}</div>
    </>
  );

  const todaysBookings =
    myBookingsQuery.data?.upcoming.filter((booking) => booking.booking_date === gridDate) ?? [];

  const unavailableText =
    selected && !isBookable(selected.slot.state)
      ? selected.slot.state === 'full'
        ? 'Someone just booked that court. Pick another time.'
        : "This time can't be booked any more. Pick another time."
      : undefined;

  return (
    <SlotsReadOnlyContext.Provider value={readOnly}>
      {/* Tablets: the phone layout in a centred column instead of stretched to the edges. */}
      <div
        aria-busy={slotsQuery.isPlaceholderData || undefined}
        className="md:mx-auto md:max-w-2xl lg:max-w-none"
      >
        <header>
          {/* Wraps under the eyebrow on narrow phones (320px) instead of breaking either line. */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="eyebrow-au whitespace-nowrap">Ahmedabad University</p>
            <QuotaLine
              summary={quota}
              when={when}
              loading={quotaQuery.isPending}
              className="whitespace-nowrap"
            />
          </div>
          <h1 className="mt-1.5 font-display text-[1.9375rem] leading-[1.1] font-bold tracking-[-0.005em] text-au-red">
            Book a court
          </h1>
        </header>
        {isDesktop ? (
          <div className="grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-8">
            <div className="min-w-0">{controls}</div>
            {settings && (
              <BookingRail
                bookings={todaysBookings}
                loading={myBookingsQuery.isPending}
                settings={settings}
                serverNow={serverNow}
              />
            )}
          </div>
        ) : (
          controls
        )}

        {selected && settings && serverNow !== undefined && sport && (
          <ConfirmBookingSheet
            court={selected.court}
            slot={selected.slot}
            sportName={sport.name}
            today={today}
            when={when}
            settings={settings}
            serverNow={serverNow}
            quota={quota}
            submitting={createBooking.isPending}
            error={createBooking.error}
            unavailableText={unavailableText}
            coolingDown={bookingCoolingDown}
            onConfirm={confirmBooking}
            onClose={closeSheet}
            onChange={changeFromSheet}
          />
        )}
      </div>
    </SlotsReadOnlyContext.Provider>
  );
}

function GridSkeleton() {
  return (
    <div className="mt-3 border-t border-ink" aria-busy="true">
      <span className="sr-only" role="status">
        Loading times
      </span>
      {[0, 1, 2, 3, 4].map((index) => (
        <div key={index} className="flex h-12 items-center justify-between border-b border-line">
          <Skeleton className="h-5 w-20 rounded-au" />
          <Skeleton className="h-4 w-24 rounded-au" />
        </div>
      ))}
    </div>
  );
}

/**
 * Venue header (SPEC §4.4): the facility photo, the sport in Playfair, where it is played, and
 * "4 courts · 10 free this evening". The count is every free court-hour (`open` + `last`) in the
 * grid on screen; `venueWhen` says which part of which day ("this evening", "today", "on Sat 12
 * Dec"), so it is true on any day.
 */
function VenueHeader({
  sportName,
  courts,
  when,
}: {
  sportName: string;
  courts: CourtSlots[];
  when: string;
}) {
  const meta = sportMeta(sportName);
  const free = freeCount(courts);
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-3.5 pt-3 pb-[11px]">
      {meta.photo ? (
        <img
          src={meta.photo}
          alt=""
          width={96}
          height={72}
          className="h-[72px] w-24 rounded-au object-cover"
        />
      ) : (
        <span aria-hidden="true" className="h-[72px] w-24 rounded-au bg-offwhite" />
      )}
      <div className="min-w-0">
        <h2 className="font-display text-[1.375rem] leading-[1.1] font-bold break-words text-ink">
          {sportName}
        </h2>
        {meta.where && <p className="mt-[3px] text-sm text-slate">{meta.where}</p>}
        <p className="mt-[3px] text-sm text-ink">
          {courts.length} {courtNoun(courts)} ·{' '}
          {free > 0 ? (
            <b className="font-semibold text-green">{free} free</b>
          ) : (
            <span>none free</span>
          )}{' '}
          {when}
        </p>
      </div>
    </div>
  );
}
