import {
  Activity,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarX2,
  ChevronRight,
  CircleCheck,
  CirclePlus,
  IdCard,
  RotateCw,
  UserX,
  Users,
} from 'lucide-react';
import { Link } from 'react-router';
import { Permission } from '@/auth/permissions';
import { VIEW_ONLY_SENTENCE } from '@/auth/roles';
import { useCan, useSession } from '@/auth/useSession';
import { Banner, Button, Card, PageHeader, Skeleton } from '@/components/ui';
import { useStaffHomeSummary } from '@/lib/api/queries';
import type { Me, StaffHomeSummary, StartingSoonSlot } from '@/lib/api/types';
import {
  formatDayHeading,
  formatTime,
  formatTimeRange,
  istDateTime,
  minutesBetween,
  toIstDateString,
} from '@/lib/time';
import {
  courtList,
  dayLabel,
  firstName,
  greetingFor,
  lowerFirst,
  startsIn,
  waitedLong,
} from './homeCopy';
import { NewHereHint } from './NewHereHint';
import { StatTile } from './StatTile';
import { TaskCard, type TaskCardProps } from './TaskCard';

/**
 * AD01 (Super admin), AD10 (Reception admin), AM01 (mobile) — Home.
 * Task-first: "Needs you now" cards (each with one button), then today's numbers with plain
 * subtitles, the next hour's games and a one-time "New here?" hint. Every staff role gets the same
 * layout; cards and sentences a role can't act on are left out (the API leaves them out too).
 */
export default function StaffHomePage() {
  const { me } = useSession();
  const canReviewIds = useCan(Permission.REVIEW_IDS);
  const canManageBookings = useCan(Permission.MANAGE_BOOKINGS);
  const canBlock = useCan(Permission.BLOCK_COURTS);
  const { data: summary, isPending, isError, refetch, isRefetching } = useStaffHomeSummary();

  if (!me) return null;

  if (isPending) return <HomeSkeleton />;

  // A failed poll keeps the last numbers on screen with a notice; the full error is for a first load.
  if (isError && !summary) {
    return (
      <>
        <PageHeader title={`Hello, ${firstName(me.full_name)}`} />
        <Banner
          tone="danger"
          title="We couldn't load today's numbers."
          text="Check your connection and try again."
          action={
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={RotateCw}
              loading={isRefetching}
              onClick={() => void refetch()}
            >
              Try again
            </Button>
          }
        />
      </>
    );
  }

  // Slots with players only; an empty slot is not a game.
  const nextHour = summary.starting_soon?.slots.filter((s) => s.booked_count > 0) ?? [];
  const tasks = buildTasks(summary, { canReviewIds, canManageBookings, canBlock });
  const { opening_time, closing_time } = me.settings;
  const today = toIstDateString(summary.server_time);
  const hours = `${formatTime(istDateTime(today, opening_time))} – ${formatTime(istDateTime(today, closing_time))}`;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      {isError && (
        <Banner
          tone="danger"
          title="Couldn't refresh"
          text="These numbers may be out of date."
          action={
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={RotateCw}
              loading={isRefetching}
              onClick={() => void refetch()}
            >
              Try again
            </Button>
          }
        />
      )}
      <div>
        <PageHeader
          className="mb-0 md:mb-0"
          title={`${greetingFor(summary.server_time)}, ${firstName(me.full_name)}`}
          subtitle={`${formatDayHeading(summary.server_time)} · Courts open ${hours}`}
        />
        {me.role === 'view_only' && (
          <Banner tone="gold" className="mt-5 hidden lg:flex" text={VIEW_ONLY_SENTENCE} />
        )}
      </div>

      <section aria-labelledby="home-needs-you">
        <h2 id="home-needs-you" className="mb-3 flex items-center gap-2 text-lg font-bold text-ink">
          <Bell aria-hidden="true" size={20} strokeWidth={2} className="text-au-red" />
          Needs you now
        </h2>
        {tasks.length > 0 ? (
          <ul
            className={
              tasks.length >= 3
                ? 'grid gap-4 md:grid-cols-2 xl:grid-cols-3'
                : 'grid gap-4 md:grid-cols-2'
            }
          >
            {tasks.map((task) => (
              <TaskCard key={task.action.to} {...task} />
            ))}
          </ul>
        ) : (
          <Card className="flex items-center gap-3">
            <CircleCheck
              aria-hidden="true"
              size={22}
              strokeWidth={2}
              className="shrink-0 text-green"
            />
            <p className="text-ink">Nothing needs you right now. New tasks show up here.</p>
          </Card>
        )}
      </section>

      <section aria-labelledby="home-right-now">
        <h2 id="home-right-now" className="mb-3 flex items-center gap-2 text-lg font-bold text-ink">
          <Activity aria-hidden="true" size={20} strokeWidth={2} className="text-au-red" />
          Right now
        </h2>
        <ul className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
          <StatTile
            icon={Users}
            label="Players on court"
            value={summary.today.players_on_court_now}
            subtitle="playing right now"
          />
          <StatTile
            icon={CalendarCheck}
            label="Bookings today"
            value={summary.today.bookings_today}
            subtitle="across all courts"
          />
          <StatTile
            icon={UserX}
            label="No-shows today"
            value={summary.today.no_shows_today}
            subtitle="spots freed for others"
          />
          <StatTile
            icon={CirclePlus}
            label="Spots free"
            value={summary.today.spots_free_today}
            subtitle="still free to book today"
          />
        </ul>
      </section>

      {nextHour.length > 0 && <NextHour games={nextHour} start={summary.starting_soon!.start} />}

      <NewHereHint
        userId={me.id}
        text={newHereText(me, { canReviewIds, canManageBookings })}
        guideId={canReviewIds ? 'check-id' : canManageBookings ? 'mark-no-show' : 'whos-playing'}
      />
    </div>
  );
}

function buildTasks(
  summary: StaffHomeSummary,
  can: { canReviewIds: boolean; canManageBookings: boolean; canBlock: boolean },
): TaskCardProps[] {
  const tasks: TaskCardProps[] = [];
  const now = summary.server_time;

  // The server leaves out (null) what the role can't act on; the UI also checks the permission.
  const ids = summary.ids_waiting;
  if (can.canReviewIds && ids) {
    const waiting = ids.count;
    if (waiting > 0) {
      const oldest = ids.oldest_waiting_since;
      tasks.push({
        icon: IdCard,
        tone: 'red',
        title: `${waiting} student${waiting === 1 ? '' : 's'} waiting for ID approval`,
        text: oldest
          ? `Oldest has waited ${waitedLong(minutesBetween(oldest, now))}. Most take under a minute.`
          : 'Most take under a minute.',
        action: { label: 'Start checking', to: '/admin/verifications', variant: 'primary' },
      });
    } else {
      tasks.push({
        icon: CircleCheck,
        tone: 'green',
        title: "No IDs waiting — you're all caught up",
        text: 'New students show up here as they send their photos.',
        action: { label: 'Open ID checks', to: '/admin/verifications' },
      });
    }
  }

  const soon = summary.starting_soon;
  if (soon && soon.games > 0) {
    tasks.push({
      icon: CalendarClock,
      tone: 'green',
      title: `${formatTime(soon.start)} games start ${startsIn(minutesBetween(now, soon.start))}`,
      text:
        `${soon.players} player${soon.players === 1 ? '' : 's'} on ${soon.games} court${soon.games === 1 ? '' : 's'}.` +
        (can.canManageBookings ? " Mark anyone who doesn't turn up." : ''),
      action: { label: 'Open Today', to: '/admin/today' },
    });
  }

  const blocks = summary.upcoming_blocks;
  const next = blocks?.items[0];
  if (can.canBlock && blocks && next) {
    const more = blocks.count_next_7_days - 1;
    tasks.push({
      icon: CalendarX2,
      tone: 'gold',
      title: `${dayLabel(next.start, now)}: ${courtList(next.venue_names)} closed for ${lowerFirst(next.reason)}`,
      text:
        `${formatTimeRange(next.start, next.end)}. Students can't book these times.` +
        (more > 0 ? ` ${more} more block${more === 1 ? '' : 's'} coming up.` : ''),
      action: { label: 'See blocks', to: '/admin/blocks' },
    });
  }

  return tasks;
}

function newHereText(me: Me, can: { canReviewIds: boolean; canManageBookings: boolean }): string {
  if (me.role === 'view_only' || !can.canManageBookings) {
    return '"Today" shows who is playing on each court, and "History & export" has past bookings to download. You can see everything but can\'t make changes.';
  }
  const start = can.canReviewIds
    ? 'Start with "ID checks" each morning, then keep "Today" open at the desk.'
    : 'Keep "Today" open at the desk to see who is playing.';
  const extra = me.role === 'super_admin' ? ' Set the booking rules once in "Booking rules".' : '';
  return `${start} Anything you mark can be undone for a few seconds.${extra}`;
}

function NextHour({ games, start }: { games: StartingSoonSlot[]; start: string }) {
  return (
    <Card as="section" padding="none" aria-labelledby="home-next-hour">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 md:px-5">
        <h2 id="home-next-hour" className="font-bold text-ink">
          Next hour
        </h2>
        <Link
          to="/admin/today"
          className="inline-flex min-h-11 items-center gap-1 font-semibold text-au-red hover:underline"
        >
          Open Today
          <ChevronRight aria-hidden="true" size={18} strokeWidth={2} />
        </Link>
      </div>
      <ul>
        {games.map((game) => {
          const full = game.booked_count >= game.capacity;
          return (
            <li
              key={game.venue_id}
              className="flex items-center gap-4 border-b border-line px-4 py-3 last:border-b-0 md:px-5"
            >
              <time dateTime={start} className="w-20 shrink-0 font-semibold text-ink">
                {formatTime(start)}
              </time>
              <span className="min-w-0 flex-1 text-ink">
                {game.sport_name} · {game.venue_name}
              </span>
              <span className="shrink-0 text-[0.9375rem] text-slate tabular-nums">
                {game.booked_count} of {game.capacity} player{game.capacity === 1 ? '' : 's'}
                {full && ' · full'}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true">
      <span className="sr-only" role="status">
        Loading Home
      </span>
      <div>
        <Skeleton className="h-9 w-72" />
        <Skeleton className="mt-3 w-96 max-w-full" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-44 rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
