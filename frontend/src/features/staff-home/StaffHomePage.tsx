import {
  CalendarCheck,
  CalendarClock,
  CalendarX2,
  ChevronRight,
  CircleCheck,
  CirclePlus,
  IdCard,
  RotateCw,
  LandPlot,
  Users,
} from 'lucide-react';
import { Link } from 'react-router';
import { Permission } from '@/auth/permissions';
import { useCan, useSession } from '@/auth/useSession';
import { Banner, Card, PageHeader, Skeleton } from '@/components/ui';
import { useStaffHomeSummary } from '@/lib/api/queries';
import type { StaffHomeSummary, StartingSoonSlot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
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
import { StatTile } from './StatTile';
import { TaskCard, type TaskCardProps } from './TaskCard';

/**
 * The greeting breaks inside a word only where the word alone is wider than the screen: at 200%
 * text on a 320 px phone "afternoon," is 294 px in a 240 px column, and /admin scrolled sideways
 * (QA 25 Dec 2026). `overflow-wrap` is inherited, so it reaches the heading from the header.
 */
const GREETING_WRAPS = 'break-words';

/**
 * AD01 (Super admin), AD10 (Admin), AM01 (mobile) — Home.
 * Task-first: "Needs you now" cards (each with one button), then today's numbers with plain
 * subtitles and the next hour's games. Every staff role gets the same layout; cards a role can't
 * act on are left out (the API leaves them out too). One booking is one whole court.
 */
export default function StaffHomePage() {
  const { me } = useSession();
  const canReviewIds = useCan(Permission.REVIEW_IDS);
  const canBlock = useCan(Permission.BLOCK_COURTS);
  const home = useStaffHomeSummary();
  const { data: summary, isError } = home;
  // Before the skeleton: the notice stays while its "Try again" runs.
  const load = useLoadFailure(home);

  if (!me) return null;

  if (load.failed) {
    return (
      <>
        <PageHeader className={GREETING_WRAPS} title={`Hello, ${firstName(me.full_name)}`} />
        <Banner
          tone="danger"
          title="We couldn't load today's numbers."
          text="Check your connection and try again."
          action={
            <TryAgainButton leadingIcon={RotateCw} retry={load} failedText="Still couldn't load." />
          }
        />
      </>
    );
  }

  if (!summary) return <HomeSkeleton />;

  const nextGames = summary.starting_soon?.slots.filter((g) => g.booked_count > 0) ?? [];
  const tasks = buildTasks(summary, { canReviewIds, canBlock });
  const { opening_time, closing_time } = me.settings;
  const today = toIstDateString(summary.server_time);
  const hours = `${formatTime(istDateTime(today, opening_time))} – ${formatTime(istDateTime(today, closing_time))}`;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <div>
        <PageHeader
          className={cn('mb-0 md:mb-0', GREETING_WRAPS)}
          title={`${greetingFor(summary.server_time)}, ${firstName(me.full_name)}`}
          subtitle={`${formatDayHeading(summary.server_time)} · Courts open ${hours}`}
        />
        {isError && (
          // A failed poll keeps the last numbers on screen and says so (as Today does).
          <Banner
            tone="gold"
            className="mt-5"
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
        )}
      </div>

      <section aria-labelledby="home-needs-you">
        <h2 id="home-needs-you" className="mb-3 text-[1.0625rem] font-semibold text-ink">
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

      {/* A size container: the tiles' columns follow the room they have in rem, so larger text
          means fewer columns (media queries do not see the page's text size). */}
      <section aria-labelledby="home-right-now" className="@container">
        <h2 id="home-right-now" className="mb-3 text-[1.0625rem] font-semibold text-ink">
          Right now
        </h2>
        {/* Four tiles: four columns from a portrait tablet (a 640 px screen less its padding is
            37.5rem), two by two on a phone, one under another when two do not fit (200% text on a
            phone: the tiles made /admin 415 px wide at 393 and 320 px; QA 25 Dec 2026). A row gap
            too, so tiles one under another do not sit border on border (round 2): each tile is a
            subgrid over three rows and sets its own gap to 0, so it stays between tiles only. */}
        <ul className="grid grid-cols-1 gap-x-3 gap-y-3 @min-[17rem]:grid-cols-2 @min-[37.5rem]:grid-cols-4 md:gap-x-4 md:gap-y-4">
          <StatTile
            icon={LandPlot}
            label="Courts in use"
            value={summary.today.courts_in_use_now}
            subtitle="being played on now"
          />
          <StatTile
            icon={CalendarCheck}
            label="Bookings today"
            value={summary.today.bookings_today}
            subtitle="across all courts"
          />
          <StatTile
            icon={CirclePlus}
            label="Available slots"
            value={summary.today.free_times_today}
            subtitle="still open to book today"
          />
          <StatTile
            icon={Users}
            label="People booked today"
            value={summary.today.players_today}
            subtitle="tentative headcount"
          />
        </ul>
      </section>

      {nextGames.length > 0 && <NextHour games={nextGames} start={summary.starting_soon!.start} />}
    </div>
  );
}

function buildTasks(
  summary: StaffHomeSummary,
  can: { canReviewIds: boolean; canBlock: boolean },
): TaskCardProps[] {
  const tasks: TaskCardProps[] = [];
  const now = summary.server_time;

  // The server leaves out (null) what this role can't act on, so a card shows only when present.
  const ids = summary.ids_waiting;
  if (can.canReviewIds && ids) {
    const oldest = ids.oldest_waiting_since;
    tasks.push(
      ids.count > 0
        ? {
            icon: IdCard,
            tone: 'red',
            title: `${ids.count} student${ids.count === 1 ? '' : 's'} waiting for ID approval`,
            text: oldest
              ? `Oldest has waited ${waitedLong(minutesBetween(oldest, now))}. Most take under a minute.`
              : 'Most take under a minute.',
            action: { label: 'Start checking', to: '/admin/verifications', variant: 'primary' },
          }
        : {
            icon: IdCard,
            tone: 'green',
            title: "No IDs waiting — you're all caught up",
            text: 'New ID checks show up here.',
            action: { label: 'Open ID checks', to: '/admin/verifications' },
          },
    );
  }

  const soon = summary.starting_soon;
  if (soon && soon.games > 0) {
    const { start, games } = soon;
    tasks.push({
      icon: CalendarClock,
      tone: 'green',
      title: `${formatTime(start)} games start ${startsIn(minutesBetween(now, start))}`,
      text: `${games} court${games === 1 ? '' : 's'} booked.`,
      action: { label: 'Open Today', to: '/admin/today' },
    });
  }

  const blocks = summary.upcoming_blocks?.items ?? [];
  if (can.canBlock && blocks.length > 0) {
    const [next] = blocks;
    const more = (summary.upcoming_blocks?.count_next_7_days ?? blocks.length) - 1;
    tasks.push({
      icon: CalendarX2,
      tone: 'gold',
      title: `${dayLabel(next.start, now)}: ${courtList(next.venue_names)} closed for ${lowerFirst(next.reason)}`,
      text:
        `${formatTimeRange(next.start, next.end)}. Students can't book these times. ` +
        `${studentsTold(next.students_notified)}.` +
        (more > 0 ? ` ${more} more block${more === 1 ? '' : 's'} coming up.` : ''),
      action: { label: 'See blocks', to: '/admin/blocks' },
    });
  }

  return tasks;
}

/** A5: "3 students told by email" from `students_notified` (the block list says the same). */
function studentsTold(count: number): string {
  if (count <= 0) return 'No bookings affected';
  return `${count} ${count === 1 ? 'student' : 'students'} told by email`;
}

function NextHour({ games, start }: { games: StartingSoonSlot[]; start: string }) {
  return (
    <Card as="section" padding="none" aria-labelledby="home-next-hour">
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-line px-4 py-3 md:px-5">
        <h2 id="home-next-hour" className="font-semibold text-ink">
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
        {games.map((game) => (
          // Wraps where the row is too narrow (200% text on a phone: the time, court and "Booked"
          // made /admin 415 px wide; QA 25 Dec 2026): the court then goes under the time, and
          // "Booked" under the court. At normal text it stays one row, down to a 320 px phone.
          <li
            key={game.venue_id}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-3 last:border-b-0 md:px-5"
          >
            <time dateTime={start} className="w-20 shrink-0 font-semibold text-ink">
              {formatTime(start)}
            </time>
            <span className="min-w-0 grow basis-20 break-words text-ink">
              {game.sport_name} · {game.venue_name}
            </span>
            <span className="shrink-0 text-[0.9375rem] text-slate">Booked</span>
          </li>
        ))}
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
          <Skeleton key={i} className="h-44 rounded-au" />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 rounded-au max-sm:last:col-span-2" />
        ))}
      </div>
    </div>
  );
}
