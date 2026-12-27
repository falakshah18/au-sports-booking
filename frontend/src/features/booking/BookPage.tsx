import { CalendarX2, CircleAlert, CircleCheck, MapPin, Undo2, WifiOff } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  createPath,
  NavigationType,
  useBlocker,
  useLocation,
  useNavigate,
  useSearchParams,
  type Location,
} from 'react-router';
import { STAGE_HOME, studentStage } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { sportMeta } from '@/components/brand/sportMeta';
import { Banner, ButtonLink, EmptyState, Skeleton, useToast } from '@/components/ui';
import { isSheetEntry, sheetEntryGoingOff } from '@/components/ui/useCloseOnBack';
import { focusMainContent, openerNow } from '@/components/ui/useFocusTrap';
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
import type { BookableSport, Booking, CourtSlots, IsoDate, Me, Slot } from '@/lib/api/types';
import { useOnline } from '@/lib/polling';
import { formatTime, toIstDateString } from '@/lib/time';
import { BookingRail } from './BookingRail';
import { BookingSuccess } from './BookingSuccess';
import {
  bookingErrorNotice,
  cancelErrorMessage,
  closedText,
  courtHoursFree,
  courtNoun,
  findSlot,
  isBookable,
  LINK_GONE,
  linkNotice,
  parseDateParam,
  parseDeepLink,
  parseSportParam,
  quotaFor,
  slotKey,
  takenNotice,
  UNDO_TOAST_MS,
  undoToastId,
  undoWindowMs,
  whenPhrase,
  type Notice,
} from './bookingUtils';
import { ConfirmBookingSheet } from './ConfirmBookingSheet';
import { BoardNote, CourtsTimesBoard } from './CourtsTimesBoard';
import { DayStrip } from './DayStrip';
import { useIsDesktop, useIsTabletUp, useServerNow } from './hooks';
import { NoticeBanner } from './NoticeBanner';
import { SlotsReadOnlyContext } from './slotsReadOnly';
import { QuotaLine } from './QuotaCard';
import { SportTiles } from './SportTiles';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { useLoadFailure } from '@/lib/useLoadFailure';

/**
 * A "Change" link in the confirm sheet names the control that gets focus back; 'done' is "Done"
 * (or Undo) on "You're in!": the booked cell, else the page heading (never <body>).
 */
type ChangeField = 'sport' | 'court' | 'day' | 'time' | 'done';

const NO_SPORTS: BookableSport[] = [];

/**
 * S05–S08 (mobile) and SD01–SD02 (desktop) — Book a court (handoff SPEC §5).
 * Top to bottom: the quota line, the title, the day strip, the sport tiles, the venue line and
 * the courts × times board on every screen (phones scroll it sideways with the court column
 * pinned; hours that are over fold behind "Earlier"), then the note under it. The grid for one
 * sport and day is polled every 15 s. Tap a free cell → confirm sheet → "You're in!" with Invite
 * friends and a 3-minute Undo toast. `409 SLOT_FULL` keeps the student on this screen with a
 * banner and a fresh grid. `/book?sport=&venue=&start=` (Invite friends) selects the sport,
 * highlights and focuses the slot, or says why it can't be booked. It never books automatically.
 * Students who aren't approved see the same board read-only, with a banner to their status page.
 */
export default function BookPage() {
  const { me } = useSession();
  const settings = me?.settings;
  const stage = me ? studentStage(me) : 'approved';
  const readOnly = stage !== 'approved';
  const isDesktop = useIsDesktop();
  const isTabletUp = useIsTabletUp();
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
  const rawDateParam = searchParams.get('date');
  const [checkedDateParam, setCheckedDateParam] = useState(false);
  const [viewDate, setViewDate] = useState<IsoDate | undefined>(() => {
    if (link) return link.date;
    const today = toIstDateString();
    const date = parseDateParam(searchParams, today, settings?.advance_booking_days ?? 0);
    return date === today ? undefined : date;
  });
  const slotsQuery = useSlots(sportId, viewDate);
  // Polling pauses while offline (lib/polling.ts), so no failed poll says so: the board does.
  const online = useOnline();
  const quotaQuery = useQuota(viewDate);
  const myBookingsQuery = useMyBookings();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Try again on the errors and the "Couldn't refresh" line: they go once it works, so focus moves
  // to the heading instead of <body>; one that fails says "still" (review of #354).
  const sportsTry = useLoadFailure(sportsQuery);
  // Per sport and day: a failure (or a Try again) for one says nothing about the next.
  const slotsTry = useLoadFailure(slotsQuery, `${sportId}/${viewDate ?? ''}`);
  // The times asked for failed: no board, not even the last sport's or day's (`keepPreviousData`),
  // until they are in, also while they are asked for again (round 4 of the review).
  const grid = slotsTry.failed ? undefined : slotsQuery.data;
  const courts = grid?.venues ?? [];
  const serverNow = useServerNow(grid?.server_time, slotsQuery.dataUpdatedAt);
  const today = grid ? toIstDateString(grid.server_time) : undefined;
  const gridDate = grid?.date;
  const queryClient = useQueryClient();
  const shownDate = useRef<{ view: IsoDate | undefined; date: IsoDate } | null>(null);
  const gridIsPlaceholder = slotsQuery.isPlaceholderData;
  useEffect(() => {
    // The grid of the same day asked for moved to another day (a poll after IST midnight, with
    // "today" on screen): quota, My bookings and the other sports' tiles are not polled, so fetch
    // them again for the new day instead of showing yesterday's counts. Picking another day is
    // not this: that day's own queries load it, and fetching them again would double the requests.
    if (!gridDate || gridIsPlaceholder) return;
    const shown = shownDate.current;
    if (shown && shown.view === viewDate && shown.date !== gridDate) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.quota.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myBookings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.slots.summary(viewDate) });
    }
    shownDate.current = { view: viewDate, date: gridDate };
  }, [gridDate, gridIsPlaceholder, viewDate, queryClient]);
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
  const [bookingSending, setBookingSending] = useState(false);
  const undoInFlight = useRef(false);
  // 429: "Book the court" comes back after Retry-After seconds (default 5).
  const bookingCoolingDown = useRetryAfter(createBooking.error);
  const [selection, setSelection] = useState<{ venueId: number; start: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [success, setSuccess] = useState<{
    booking: Booking;
    /** Bookings left that day after this one, and the daily limit (for "You're in!"). */
    remaining: number | null;
    limit: number | null;
  } | null>(null);
  // The booking "You're in!" shows, for the toast's Undo: it keeps the closure of the render where
  // Book was tapped, when `success` was still null (review of #354).
  const successShown = useRef<string | null>(null);
  useEffect(() => {
    successShown.current = success?.booking.id ?? null;
  }, [success]);

  // "You're in!" and the open sheets hold a history entry of their own, so Back returns to the
  // board (useCloseOnBack). A link followed from one (a tab, the wordmark; this page's own
  // changes to the address are let through) must not leave that entry behind (review of #354):
  // - to another page: it takes that entry's place instead of adding a page on top (otherwise Back
  //   from My bookings came to the board and the next Back went /book → /book, nothing to see);
  // - to Book a court itself on "You're in!" (the Book tab, the wordmark): that is Done;
  // - while the entry is coming off (its sheet just closed: Done and a tab at once, a double tap;
  //   Forward onto a closed sheet's entry, which the page steps back off): once it is off, as the
  //   link meant to (if it goes anywhere else).
  const location = useLocation();
  const ownNavigation = useRef(false);
  const blockedReplace = useRef(false);
  const afterSheet = useRef<{ to: Location; replace: boolean } | null>(null);
  // Leaving for sign-in is never held (F-01, 25 Dec 2026): the session has ended
  // (useSessionEvents clears `me` before it navigates), so the guard takes this page away in the
  // next render, and a navigation held here would be dropped with it.
  const leaving = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    if (historyAction === NavigationType.Pop || ownNavigation.current || !isSheetEntry()) {
      return false;
    }
    if (nextLocation.pathname === '/login' || queryClient.getQueryData(queryKeys.me) === null) {
      return false;
    }
    const samePage = nextLocation.pathname === currentLocation.pathname;
    blockedReplace.current = historyAction === NavigationType.Replace || samePage;
    if (success && samePage) setSuccess(null); // the tap on the link, like Done
    return true;
  });

  /** This page's own changes to the address: the blocker above lets them through. */
  function asOwnNavigation(go: () => void) {
    ownNavigation.current = true;
    try {
      go();
    } finally {
      ownNavigation.current = false;
    }
  }

  function goTo(to: Location, replace: boolean) {
    asOwnNavigation(() => void navigate(to, { replace, state: to.state as unknown }));
  }

  function replaceParams(params: Record<string, string>) {
    asOwnNavigation(() => setSearchParams(params, { replace: true }));
  }

  // reset() reaches the next render or two late: act on each blocked navigation once. This runs
  // after the commit, once a sheet closed in it has let go of its entry.
  const handled = useRef<typeof leaving | null>(null);
  useEffect(() => {
    if (leaving.state !== 'blocked' || handled.current === leaving) return;
    handled.current = leaving;
    const to = leaving.location;
    leaving.reset();
    if (!sheetEntryGoingOff()) {
      goTo(to, true);
      return;
    }
    const elsewhere = createPath(to) !== createPath(location);
    afterSheet.current = elsewhere ? { to, replace: blockedReplace.current } : null;
  });
  useEffect(() => {
    const after = afterSheet.current;
    if (!after || sheetEntryGoingOff()) return;
    afterSheet.current = null;
    // The entry is off (useCloseOnBack always takes it off, by a Back): follow the link from
    // wherever that left the page, through the blocker again (it may have landed on a sheet's
    // entry still open, "You're in!" under a closed Invite sheet).
    void navigate(after.to, { replace: after.replace, state: after.to.state as unknown });
  });
  const [handledLink, setHandledLink] = useState<string | null>(null);
  // "Change" in the confirm sheet: the control to focus once the sheet has closed (and put focus
  // back on its opener), then cleared.
  const pendingFocus = useRef<{ field: ChangeField; key: string | null } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const dayStripRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const timesRef = useRef<HTMLDivElement>(null);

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
        // A linked hour that is over (closed or booked then, too) is folded: unfold it.
        const over =
          found.slot.state === 'past' ||
          (serverNow !== undefined && Date.parse(found.slot.end) <= serverNow);
        if (over) setShowEarlier(true);
        const why = linkNotice(found.court, found.slot, quota, when);
        setNotice(why);
      }
    }
  }

  /* Non-link `?date=` was initially checked against the device clock so normal loads stay one
     request. Once the server's clock arrives (or refuses an out-of-window date), re-check once
     so a skewed device clock never drops a valid day or strands the page on an error. */
  if (!link && !checkedDateParam && rawDateParam) {
    if (viewDate && slotsQuery.isError && isApiError(slotsQuery.error, 'INVALID_WINDOW')) {
      setCheckedDateParam(true);
      setViewDate(undefined);
    } else if (grid?.server_time && settings !== undefined && !gridIsPlaceholder) {
      setCheckedDateParam(true);
      const serverToday = toIstDateString(grid.server_time);
      const serverDate = parseDateParam(searchParams, serverToday, settings.advance_booking_days);
      if (serverDate === undefined) {
        if (viewDate !== undefined) setViewDate(undefined);
      } else if (serverDate !== serverToday && viewDate !== serverDate) {
        setViewDate(serverDate);
      }
    }
  }

  const selected = selection ? findSlot(grid, selection.venueId, selection.start) : null;
  const selectedKey = selected ? slotKey(selected.court.venue_id, selected.slot.start) : null;

  // The 15 s poll shows someone else booked the court in the open sheet: close it and say so
  // above the grid (the same words as a 409 SLOT_FULL), so the student picks again.
  if (selected && selected.slot.state === 'full' && !createBooking.isPending && !bookingSending) {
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
    else if (request.field === 'done') target = cell ?? headingRef.current;
    else target = cell ?? timesRef.current?.querySelector<HTMLElement>('button');
    // Never behind an open sheet: the toast's Undo can be pressed inside one (the toasts move
    // into it), and a cell on the board under it would take Enter (review of #354). Its panel.
    const sheet = document.querySelector<HTMLElement>('[aria-modal="true"]');
    if (sheet && target && !sheet.contains(target)) target = sheet;
    target?.focus();
  }, [focusTick]);

  /** Drop `venue` / `start` once the link has done its job (keeps `?sport=`). */
  function clearLinkParams() {
    if (!searchParams.has('venue') && !searchParams.has('start') && !searchParams.has('date'))
      return;
    replaceParams(sportId ? { sport: String(sportId) } : {});
  }

  function selectSport(id: number) {
    if (!checkedDateParam) setCheckedDateParam(true);
    replaceParams({ sport: String(id) });
    setSelection(null);
    setNotice(null);
    setHighlightKey(null);
    setShowEarlier(false);
  }

  function selectDay(date: IsoDate) {
    if (!checkedDateParam) setCheckedDateParam(true);
    setViewDate(date === today ? undefined : date);
    setSelection(null);
    setNotice(null);
    setHighlightKey(null);
    setShowEarlier(false);
    clearLinkParams();
  }

  function pickSlot(court: CourtSlots, slot: Slot) {
    // As closeSheet and changeFromSheet: never reset a booking that is on its way.
    if (bookingInFlight.current) return;
    if (!checkedDateParam) setCheckedDateParam(true);
    if (slot.state === 'mine') {
      void navigate('/my-bookings');
      return;
    }
    // The board on screen is the previous sport's or day's while the next one loads: a tap on it
    // would book the wrong court or day.
    if (readOnly || !isBookable(slot.state) || grid?.sport_id !== sportId) return;
    if (slotsQuery.isPlaceholderData) return;
    createBooking.reset();
    setSelection({ venueId: court.venue_id, start: slot.start });
    setNotice(null);
    setHighlightKey(null);
    clearLinkParams();
  }

  function closeSheet() {
    // Escape, Close, the backdrop or a Change link while the booking is being sent: keep the sheet
    // until the answer comes. Closing would drop it (reset() detaches the request), so a court
    // booked on the server would never say "You're in!" (the same bug as #86 for Cancel).
    if (bookingInFlight.current) return;
    setSelection(null);
    createBooking.reset();
    clearLinkParams();
  }

  /** "Change" in the confirm sheet: close it and put focus on the control it names. */
  function changeFromSheet(field: ChangeField) {
    if (bookingInFlight.current) return;
    pendingFocus.current = { field, key: selectedKey };
    closeSheet();
    setFocusTick((tick) => tick + 1);
  }

  /** Book a court is on screen: an Undo pressed in the toast can end after the student left. */
  const onPage = useRef(false);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  /** Focus lost: on <body>, or on an element that has left the page. */
  const focusLost = () => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected;
  };

  /**
   * Focus to the court `booking` was on (the heading if it is not on the board, the sheet if one is
   * open), or once Book a court has gone (the toast followed the student to another page), that
   * page's heading, without scrolling.
   */
  function focusCourtOf(booking: Booking) {
    if (!onPage.current) {
      focusMainContent({ preventScroll: true });
      return;
    }
    pendingFocus.current = { field: 'done', key: slotKey(booking.venue_id, booking.start_time) };
    setFocusTick((tick) => tick + 1);
  }

  async function undo(booking: Booking) {
    if (undoInFlight.current) return;
    undoInFlight.current = true;
    try {
      await cancelBooking.mutateAsync({ bookingId: booking.id });
      toast.show({ message: 'Booking undone. The court is available again.', icon: Undo2 });
      // From "You're in!" (its Undo goes with it), or focus lost meanwhile: focus goes to the court
      // just freed, else the heading, never <body>. Focus the student moved elsewhere stays.
      if ((onPage.current && successShown.current === booking.id) || focusLost()) {
        focusCourtOf(booking);
      }
      setSuccess((current) => (current?.booking.id === booking.id ? null : current));
    } catch (error) {
      toast.show({ message: cancelErrorMessage(error), icon: CircleAlert, tone: 'danger' });
    } finally {
      undoInFlight.current = false;
    }
  }

  /**
   * Undo in the toast. The toast closes as it is pressed, taking focus with it: this alone moves
   * focus (round 5, student-r4-2: the toast also returned it, to the control Undo was reached from,
   * such as a Cancel the undo then removes, and the move to the freed court never came). Straight
   * away, so focus is never on <body> while the request runs: to the court (it reads "Avl" once
   * the undo is through), or on another page, its heading. Only if focus was on Undo, or on <body>
   * (a tap in Safari, which does not focus buttons): focus elsewhere stays.
   */
  function undoFromToast(booking: Booking) {
    const active = document.activeElement;
    if (!active || active === document.body || active === openerNow()) focusCourtOf(booking);
    void undo(booking);
  }

  // The Undo toast on screen, if any: one at a time (a new booking replaces the old one's).
  const undoToastShown = useRef<string | null>(null);

  function showUndoToast(booking: Booking) {
    const ms = undoWindowMs(booking);
    if (!settings?.enable_self_cancellation || ms <= 0) return;
    if (undoToastShown.current) toast.dismiss(undoToastShown.current);
    // Named after the booking, so cancelling it in My bookings or the rail closes this toast.
    undoToastShown.current = undoToastId(booking.id);
    // On screen for a few seconds only (raters, 22 Dec 2026: for the whole 3 minutes it sat over
    // the board, the Invite sheet and My bookings). Undo stays on "You're in!" and as Cancel on
    // My bookings and the rail for the whole window.
    toast.show({
      id: undoToastShown.current,
      message: `Booked. Undo within ${Math.max(1, Math.round(ms / 60_000))} min`,
      icon: CircleCheck,
      duration: Math.min(ms, UNDO_TOAST_MS),
      // No returnFocus: undoFromToast moves focus itself, here and on the pages the toast follows
      // the student to (round 5).
      action: { label: 'Undo', onClick: () => undoFromToast(booking) },
    });
  }

  function confirmBooking(companions: number) {
    if (!selected || bookingInFlight.current) return;
    bookingInFlight.current = true;
    setBookingSending(true);
    const { court, slot } = selected;
    const remainingAfter = quota ? Math.max(0, quota.remaining - 1) : null;
    const limit = quota?.limit ?? null;
    createBooking.mutate(
      { venue_id: court.venue_id, start_time: slot.start, end_time: slot.end, companions },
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
          const why = bookingErrorNotice(error, court, slot, when);
          if (!why) return;
          setSelection(null);
          setNotice(why);
          clearLinkParams();
        },
        onSettled: () => {
          bookingInFlight.current = false;
          setBookingSending(false);
        },
      },
    );
  }

  if (success) {
    const { booking } = success;
    const undoMs = settings?.enable_self_cancellation ? undoWindowMs(booking) : 0;
    return (
      <BookingSuccess
        booking={booking}
        today={today}
        remainingToday={success.remaining}
        dailyLimit={success.limit}
        undoUntil={undoMs > 0 ? Date.parse(booking.created_at) + undoMs : null}
        undoDurationMs={undoMs}
        onUndo={() => void undo(booking)}
        undoing={cancelBooking.isPending}
        onDone={() => {
          // Back to the board with focus on the court just booked (now "Yours"), not <body>.
          pendingFocus.current = {
            field: 'done',
            key: slotKey(booking.venue_id, booking.start_time),
          };
          setSuccess(null);
          setFocusTick((tick) => tick + 1);
        }}
      />
    );
  }

  /* ── Page ─────────────────────────────────────────────────────────────── */

  // Today from the server's clock once the grid is in; the device's IST date until then.
  const stripToday = today ?? toIstDateString();
  // The sport of the grid on screen (the previous sport's grid stays while the next one loads).
  const gridSport = grid ? (sports.find((s) => s.id === grid.sport_id) ?? sport) : undefined;

  let body: ReactNode;
  // Only when there are none to show: a failed refresh (offline, on focus) keeps the board. The
  // error stays while they are asked for again (TanStack goes back to pending with no data).
  if (sportsTry.failed) {
    body = (
      <Banner
        tone="danger"
        title={
          sportsTry.failedAgain
            ? "We still couldn't load the sports."
            : "We couldn't load the sports."
        }
        text={getErrorMessage(sportsTry.error)}
        action={<TryAgainButton retry={sportsTry} focusTarget={() => headingRef.current} />}
      />
    );
  } else if (sportsQuery.isPending) {
    body = <GridSkeleton />;
  } else if (!sport) {
    body = (
      <EmptyState
        icon={CalendarX2}
        title="No courts are open for booking today."
        text="Please check again later."
      />
    );
  } else if (slotsTry.failed) {
    body = (
      <Banner
        tone="danger"
        title={
          slotsTry.failedAgain ? "We still couldn't load the times." : "We couldn't load the times."
        }
        text={getErrorMessage(slotsTry.error)}
        action={<TryAgainButton retry={slotsTry} focusTarget={() => headingRef.current} />}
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
  } else {
    body = (
      <div ref={timesRef}>
        <CourtsTimesBoard
          courts={courts}
          sportName={sport.name}
          showEarlier={showEarlier}
          onToggleEarlier={() => setShowEarlier((value) => !value)}
          selectedKey={selectedKey}
          highlightKey={highlightKey}
          onPick={pickSlot}
          now={serverNow}
        />
        <BoardNote courts={courts} readOnly={readOnly} now={serverNow} />
      </div>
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
        <SportTiles
          sports={sports}
          selectedId={sportId}
          onSelect={selectSport}
          date={viewDate}
          loading={sportsQuery.isPending}
        />
      </div>
      {readOnly && (
        <Banner
          tone="info"
          className="mt-4 mb-1"
          {...readOnlyCopy(stage, me)}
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
          focusAfterDismiss={headingRef}
          onDismiss={() => {
            setNotice(null);
            clearLinkParams();
          }}
        />
      )}
      {/* One live region that stays on the page, empty when all is well: a region that mounts
          with its text is often not read out (review of #354). */}
      <div role="status">
        {!online && grid && (
          <p className="mt-3 flex items-start gap-1.5 text-[0.9375rem] leading-snug text-amber">
            <WifiOff aria-hidden="true" size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
            <span>
              You&apos;re offline — showing times from {formatTime(grid.server_time)}. They update
              when you&apos;re back online.
            </span>
          </p>
        )}
        {online && couldntRefresh(slotsQuery) && grid && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 text-[0.9375rem] text-amber">
            <span>
              {slotsTry.failedAgain ? "Still couldn't refresh" : "Couldn't refresh"} — showing times
              from {formatTime(grid.server_time)}
            </span>
            <TryAgainButton retry={slotsTry} focusTarget={() => headingRef.current} />
          </div>
        )}
      </div>
      {gridSport && courts.length > 0 && <VenueLine sportName={gridSport.name} courts={courts} />}
      <div className={grid && courts.length > 0 ? 'mt-1' : 'mt-4'}>{body}</div>
    </>
  );

  const todaysBookings =
    myBookingsQuery.data?.upcoming.filter((booking) => booking.booking_date === gridDate) ?? [];

  // While the booking is being sent, a poll (or the refetch when the network comes back) can show
  // the court as "Yours" before the answer arrives: that is the booking going through, not a
  // court that can't be booked (raters, 22 Dec 2026). Say nothing until the answer comes.
  const unavailableText =
    selected && !createBooking.isPending && !bookingSending && !isBookable(selected.slot.state)
      ? selected.slot.state === 'full'
        ? 'Someone just booked that court. Pick another time.'
        : "This time can't be booked any more. Pick another time."
      : undefined;

  return (
    <SlotsReadOnlyContext.Provider value={readOnly}>
      {/* The column My bookings and Profile use below 1024px, so the title does not jump sideways
          between the tabs (review of #354); on a desktop Book uses all of StudentLayout's. */}
      <div
        aria-busy={(slotsQuery.isPlaceholderData && !slotsTry.failed) || undefined}
        className="mx-auto max-w-2xl lg:mx-0 lg:max-w-none"
      >
        <header>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-display text-[2rem] leading-[1.1] font-normal tracking-[-0.01em] text-ink lg:text-[2.5rem]"
          >
            Book a court
          </h1>
          {/* Nothing to count for a student who can't book yet (raters, 22 Dec 2026). */}
          {!readOnly && (
            <QuotaLine
              summary={quota}
              when={when}
              sportName={gridSport?.name ?? sport?.name}
              loading={quotaQuery.isPending}
              // Directly below the title on every screen size (24 Dec 2026).
              className="mt-1 text-[0.875rem] text-left"
            />
          )}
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
                when={when}
                readOnly={readOnly}
                className="lg:mt-4"
              />
            )}
          </div>
        ) : (
          <>
            {controls}
            {/* Tablets (640-1023 px): the day's bookings and the key under the board instead of
                an empty half screen (raters, 22 Dec 2026). Phones keep the words in the cells. */}
            {settings && isTabletUp && (
              <div className="mt-8">
                <BookingRail
                  bookings={todaysBookings}
                  loading={myBookingsQuery.isPending}
                  settings={settings}
                  serverNow={serverNow}
                  when={when}
                  readOnly={readOnly}
                  className="sm:grid sm:grid-cols-2 sm:items-start sm:gap-6"
                />
              </div>
            )}
          </>
        )}

        {selected && settings && serverNow !== undefined && sport && (
          <ConfirmBookingSheet
            key={`${selected.court.venue_id}-${selected.slot.start}`}
            court={selected.court}
            slot={selected.slot}
            sportName={sport.name}
            today={today}
            when={when}
            settings={settings}
            serverNow={serverNow}
            quota={quota}
            submitting={createBooking.isPending || bookingSending}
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

/**
 * The banner over a read-only board, in the words of the student's own stage (raters, 22 Dec
 * 2026: rejected, expired and "visit the office" students were all told "booking opens once your
 * ID is approved").
 */
function readOnlyCopy(stage: ReturnType<typeof studentStage>, me: Me | null | undefined) {
  const look = 'You can look at the times.';
  switch (stage) {
    case 'pending':
      return {
        title: "Your ID check isn't finished yet",
        text: `${look} Booking opens once the Sports Office approves your ID.`,
      };
    case 'expired':
      return {
        title: 'Your ID check has ended',
        text: `${look} Renew your ID check to book again.`,
      };
    case 'needs_onboarding':
      return {
        title: "You can't book yet",
        text: `${look} Send photos of your ID card to book.`,
      };
    default:
      return {
        title: "You can't book until your ID check is sorted",
        text:
          me?.rejection?.allow_reupload === false
            ? `${look} Please visit the Sports Office to book again.`
            : `${look} Send new photos of your ID card to book.`,
      };
  }
}

function GridSkeleton() {
  return (
    <div className="mt-3" aria-busy="true">
      <span className="sr-only" role="status">
        Loading times
      </span>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="flex h-14 items-center gap-2 border-t border-line">
          <Skeleton className="h-4 w-14 rounded-md" />
          {[0, 1, 2, 3].map((cell) => (
            <Skeleton key={cell} className="h-11 flex-1 rounded-md" />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The line above the board: where the sport is played, then "5 courts · 10 Avl" (every court-hour
 * still available on the day on screen).
 */
function VenueLine({ sportName, courts }: { sportName: string; courts: CourtSlots[] }) {
  const { where } = sportMeta(sportName);
  const free = courtHoursFree(courts);
  return (
    <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3 pb-1 text-[0.8125rem] text-slate">
      <span className="flex min-w-0 items-center gap-1.5">
        {where && (
          <>
            <MapPin aria-hidden="true" size={15} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">{where}</span>
          </>
        )}
      </span>
      <span className="shrink-0 tabular-nums">
        {courts.length} {courtNoun(courts)} ·{' '}
        <b className="font-semibold text-ink">{free > 0 ? `${free} Avl` : '0 Avl'}</b>
      </span>
    </div>
  );
}
