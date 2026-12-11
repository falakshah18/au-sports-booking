import { CalendarDays, CalendarX2, CircleAlert, CircleCheck, Undo2, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Banner, Button, EmptyState, PageHeader, Skeleton, useToast } from '@/components/ui';
import {
  getErrorMessage,
  isApiError,
  useCancelBooking,
  useCreateBooking,
  useMyBookings,
  useQuota,
  useSlots,
  useSports,
} from '@/lib/api';
import type { Booking, CourtSlots, IsoDate, Slot, Sport } from '@/lib/api/types';
import { formatDate, formatTime, toIstDateString } from '@/lib/time';
import { BookingRail } from './BookingRail';
import { BookingSuccess } from './BookingSuccess';
import {
  bookingErrorNotice,
  capacityHint,
  closedText,
  findSlot,
  formatLongDay,
  isBookable,
  linkNotice,
  parseDeepLink,
  parseSportParam,
  quotaFor,
  slotKey,
  undoWindowMs,
  whenPhrase,
  type Notice,
} from './bookingUtils';
import { ConfirmBookingSheet } from './ConfirmBookingSheet';
import { CourtCard } from './CourtCard';
import { CourtsTimesBoard } from './CourtsTimesBoard';
import { useIsDesktop, useServerNow } from './hooks';
import { NoticeBanner } from './NoticeBanner';
import { QuotaCard } from './QuotaCard';
import { SportChips } from './SportChips';

const NO_SPORTS: Sport[] = [];

/**
 * S05–S08 (mobile) and SD01–SD02 (desktop) — Book a court.
 * Same-day grid for one sport, polled every 15 s. Tap an open time → confirm sheet → "You're in!"
 * with Invite friends and a 3-minute Undo toast. `409 SLOT_FULL` keeps the student on this screen
 * with a banner and a fresh grid. `/book?sport=&venue=&start=` (Invite friends) selects the sport,
 * highlights the slot and opens the confirm sheet when it can be booked, or says why not.
 */
export default function BookPage() {
  const { me } = useSession();
  const settings = me?.settings;
  const isDesktop = useIsDesktop();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const link = parseDeepLink(searchParams);

  const sportsQuery = useSports();
  const sports = sportsQuery.data ?? NO_SPORTS;
  const sport = sports.find((s) => s.id === parseSportParam(searchParams)) ?? sports[0];
  const sportId = sport?.id;

  // Day on screen: today, or the day of an Invite friends link (when the booking window allows).
  const [viewDate, setViewDate] = useState<IsoDate | undefined>(() => link?.date);
  const slotsQuery = useSlots(sportId, viewDate);
  const quotaQuery = useQuota(viewDate);
  const myBookingsQuery = useMyBookings();
  const grid = slotsQuery.data;
  const courts = grid?.venues ?? [];
  const serverNow = useServerNow(grid?.server_time, slotsQuery.dataUpdatedAt);
  const today = grid ? toIstDateString(grid.server_time) : undefined;
  const gridDate = grid?.date;
  const when = whenPhrase(gridDate, today);
  const quota = quotaFor(
    quotaQuery.data,
    sportId,
    courts.map((court) => court.venue_id),
  );

  const createBooking = useCreateBooking();
  const cancelBooking = useCancelBooking();
  const [selection, setSelection] = useState<{ venueId: number; start: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [expandedCourts, setExpandedCourts] = useState<ReadonlySet<number>>(() => new Set());
  const [boardEarlier, setBoardEarlier] = useState(false);
  const [success, setSuccess] = useState<Booking | null>(null);
  const [handledLink, setHandledLink] = useState<string | null>(null);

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
      setNotice({
        id: 'link-date',
        source: 'link',
        tone: 'info',
        title: `That invite is for ${formatDate(link.date)}`,
        text: "That day can't be booked right now, so these are today's times.",
      });
    } else if (grid && grid.sport_id === link.sportId && grid.date === link.date) {
      setHandledLink(link.key);
      const found = findSlot(grid, link.venueId, link.start);
      if (!found) {
        const courtExists = grid.venues.some((court) => court.venue_id === link.venueId);
        setNotice({
          id: `link-missing-${link.key}`,
          source: 'link',
          tone: 'warn',
          title: courtExists
            ? "That time isn't on the list any more"
            : "That court isn't open for booking right now",
          text: courtExists
            ? 'The times may have changed. Pick another one below.'
            : 'Pick another court or time below.',
        });
      } else {
        setHighlightKey(slotKey(found.court.venue_id, found.slot.start));
        if (found.slot.state === 'past') {
          setExpandedCourts((current) => new Set(current).add(found.court.venue_id));
          setBoardEarlier(true);
        }
        const why = linkNotice(found.court, found.slot, quota);
        setNotice(why);
        setSelection(why ? null : { venueId: found.court.venue_id, start: found.slot.start });
      }
    }
  }

  const selected = selection ? findSlot(grid, selection.venueId, selection.start) : null;
  const selectedKey = selected ? slotKey(selected.court.venue_id, selected.slot.start) : null;

  /** Drop `venue` / `start` once the link has done its job (keeps `?sport=`). */
  function clearLinkParams() {
    if (!searchParams.has('venue') && !searchParams.has('start')) return;
    setSearchParams(sportId ? { sport: String(sportId) } : {}, { replace: true });
  }

  function selectSport(id: number) {
    setSearchParams({ sport: String(id) }, { replace: true });
    setSelection(null);
    setNotice(null);
    setHighlightKey(null);
    setExpandedCourts(new Set());
    setBoardEarlier(false);
  }

  function pickSlot(court: CourtSlots, slot: Slot) {
    if (slot.state === 'mine') {
      void navigate('/my-bookings');
      return;
    }
    if (!isBookable(slot.state)) return;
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

  async function undo(booking: Booking) {
    try {
      await cancelBooking.mutateAsync({ bookingId: booking.id });
      toast.show({ message: 'Booking undone. Your spot is free again.', icon: Undo2 });
      setSuccess((current) => (current?.id === booking.id ? null : current));
    } catch (error) {
      toast.show({ message: getErrorMessage(error), icon: CircleAlert, tone: 'danger' });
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
    if (!selected) return;
    const { court, slot } = selected;
    createBooking.mutate(
      { venue_id: court.venue_id, start_time: slot.start, end_time: slot.end },
      {
        onSuccess: (booking) => {
          setSelection(null);
          setNotice(null);
          setHighlightKey(null);
          setSuccess(booking);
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
      },
    );
  }

  if (success) {
    return <BookingSuccess booking={success} today={today} onDone={() => setSuccess(null)} />;
  }

  /* ── Page ─────────────────────────────────────────────────────────────── */

  const eyebrow = gridDate ? (
    <>
      <CalendarDays aria-hidden="true" size={18} strokeWidth={2} />
      <span>
        {gridDate === today ? `Today · ${formatLongDay(gridDate)}` : formatLongDay(gridDate)}
      </span>
      {gridDate !== today && (
        <button
          type="button"
          onClick={() => setViewDate(undefined)}
          className="ml-1 min-h-11 rounded-lg px-1 font-semibold text-au-red underline"
        >
          Show today
        </button>
      )}
    </>
  ) : (
    <Skeleton className="h-4 w-56" />
  );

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
        title="No sports are open for booking right now"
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
        title={`No ${sport.name.toLowerCase()} courts are open right now`}
        text="Try another sport, or check again later."
      />
    );
  } else if (isDesktop) {
    body = (
      <CourtsTimesBoard
        courts={courts}
        sportName={sport.name}
        showEarlier={boardEarlier}
        onToggleEarlier={() => setBoardEarlier((value) => !value)}
        selectedKey={selectedKey}
        highlightKey={highlightKey}
        onPick={pickSlot}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {courts.map((court) => (
          <CourtCard
            key={court.venue_id}
            court={court}
            showEarlier={expandedCourts.has(court.venue_id)}
            onToggleEarlier={() =>
              setExpandedCourts((current) => {
                const next = new Set(current);
                if (!next.delete(court.venue_id)) next.add(court.venue_id);
                return next;
              })
            }
            selectedKey={selectedKey}
            highlightKey={highlightKey}
            onPick={pickSlot}
          />
        ))}
      </div>
    );
  }

  const controls = (
    <>
      <SportChips
        sports={sports}
        selectedId={sportId}
        onSelect={selectSport}
        loading={sportsQuery.isPending}
      />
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
      {courts.length > 0 && (
        <p className="mb-4 flex items-start gap-2 text-[0.9375rem] text-slate">
          <Users aria-hidden="true" size={20} strokeWidth={2} className="mt-px shrink-0" />
          {capacityHint(courts, isDesktop)}
        </p>
      )}
      {slotsQuery.isRefetchError && grid && (
        <p role="status" className="mb-3 text-[0.9375rem] text-amber">
          We couldn&apos;t refresh the times just now. Showing them as of{' '}
          {formatTime(grid.server_time)}; we&apos;ll keep trying.
        </p>
      )}
      {body}
    </>
  );

  const todaysBookings =
    myBookingsQuery.data?.upcoming.filter((booking) => booking.booking_date === gridDate) ?? [];

  return (
    <div>
      <PageHeader
        eyebrow={eyebrow}
        title="Book a court"
        actions={
          isDesktop ? (
            <QuotaCard compact summary={quota} when={when} loading={quotaQuery.isPending} />
          ) : undefined
        }
      />
      {!isDesktop && (
        <QuotaCard summary={quota} when={when} loading={quotaQuery.isPending} settings={settings} />
      )}

      {isDesktop ? (
        <div className="grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-6">
          <div className="min-w-0">{controls}</div>
          {settings && (
            <BookingRail
              bookings={todaysBookings}
              loading={myBookingsQuery.isPending}
              settings={settings}
              serverNow={serverNow}
              quota={quota}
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
          onConfirm={confirmBooking}
          onClose={closeSheet}
        />
      )}
    </div>
  );
}

function GridSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading times
      </span>
      {[0, 1].map((index) => (
        <div key={index} className="rounded-xl border border-line bg-white p-4">
          <Skeleton className="mb-4 h-6 w-32" />
          <div className="grid grid-cols-3 gap-2">
            {[0, 1, 2, 3, 4, 5].map((cell) => (
              <Skeleton key={cell} className="h-14 rounded-lg" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
