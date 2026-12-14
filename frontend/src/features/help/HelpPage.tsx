import {
  Ban,
  CalendarClock,
  ChevronDown,
  Clock,
  History,
  IdCard,
  LandPlot,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { can, type Permission } from '@/auth/permissions';
import { useSession } from '@/auth/useSession';
import { Card, PageHeader } from '@/components/ui';

interface Guide {
  id: string;
  icon: LucideIcon;
  title: string;
  /** Who sees it (hidden for roles that can't do it). null = everyone. */
  permission: Permission | null;
  steps: string[];
  tip?: string;
}

const GUIDES: Guide[] = [
  {
    id: 'ids',
    icon: IdCard,
    title: 'Check a student’s ID',
    permission: 'review_ids',
    steps: [
      'Open ID checks. The student who has waited longest is first.',
      'Look at both photos next to what the student typed.',
      'Tick the 3 checks: it is a real AU ID card, the name matches, the programme and year match.',
      'Press Approve ID (or A on a keyboard). The next student opens by itself.',
      'If something is wrong, press Reject…, pick a reason and read the message the student will get before you send it.',
    ],
    tip: 'Busy start of term? Use “Approve several at once”, but look at each photo first.',
  },
  {
    id: 'today',
    icon: CalendarClock,
    title: 'See who is playing and mark no-shows',
    permission: 'view_bookings',
    steps: [
      'Open Today. The current hour is marked “Now”; each court shows how many spots are booked, like 3/4.',
      'Tap a court and time to see who booked it.',
      'If a player has not come, press No-show next to their name once the no-show time has passed (Booking rules says how long).',
      'Marked the wrong person? Press Undo in the message that appears, or Undo no-show in the list.',
      'To cancel one player’s booking, use Cancel booking… and write the reason — the student is emailed.',
    ],
    tip: 'View only staff see the same lists without any buttons.',
  },
  {
    id: 'blocks',
    icon: Ban,
    title: 'Close courts for practice, events or repairs',
    permission: 'block_courts',
    steps: [
      'Open Block courts and press New block.',
      'Pick the courts (or “All badminton”).',
      'Pick the start and end time and the first day. For weekly practice, turn on “Repeat every week”, pick the days and the last day (up to about 6 months).',
      'Write the reason students will see, for example “Team training”.',
      'Read the check: it says how many students had booked. The button says exactly what will happen, like “Block & cancel 5 bookings”. Each of them gets an email with your reason.',
    ],
    tip: 'To stop a repeating block early, press Remove block and choose every day in the series.',
  },
  {
    id: 'courts',
    icon: LandPlot,
    title: 'Change how many players fit on a court',
    permission: 'manage_setup',
    steps: [
      'Open Courts & spots.',
      'Choose Shared spots (several players) or Whole court (one booking takes it).',
      'Use − and + to set the players per time slot, then press Save changes at the bottom.',
      'To close a court, switch it to Closed. You will see how many bookings that cancels before anything happens.',
    ],
    tip: 'New numbers apply to new bookings only. Students who already booked keep their spot.',
  },
  {
    id: 'staff',
    icon: UserPlus,
    title: 'Add a staff member',
    permission: 'manage_staff',
    steps: [
      'Open Staff & roles and press Add staff member.',
      'Type their @ahduni.edu.in email.',
      'Pick what they should be able to do. View only is chosen for you — pick more only if they need it.',
      'Press the button (it repeats your choice, like “Add as View only”). They get access the first time they sign in with Google.',
    ],
  },
  {
    id: 'history',
    icon: History,
    title: 'Download the booking history',
    permission: 'view_history',
    steps: [
      'Open History & export.',
      'Pick the dates (for example “This month”), a sport, or Played / No-show / Cancelled.',
      'Press Download spreadsheet. The file opens in Excel or Google Sheets and has exactly the rows you filtered.',
    ],
  },
];

/** Help & how-to: short, task-by-task guides, showing only what the signed-in role can do. */
export default function HelpPage() {
  const { me } = useSession();
  const guides = GUIDES.filter((g) => g.permission === null || can(me, g.permission));

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Help & how-to"
        subtitle="Short guides for each task. Each takes about 2 minutes to read."
      />
      <ul className="flex flex-col gap-3">
        {guides.map((guide) => {
          const Icon = guide.icon;
          return (
            <Card as="li" padding="none" key={guide.id}>
              <details className="group">
                <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 md:px-5 [&::-webkit-details-marker]:hidden">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gold-tint text-gold-dark">
                    <Icon aria-hidden="true" size={22} strokeWidth={2} />
                  </span>
                  <span className="flex-1 font-semibold text-ink">{guide.title}</span>
                  <span className="hidden items-center gap-1 text-sm text-slate sm:flex">
                    <Clock aria-hidden="true" size={16} strokeWidth={2} />2 min
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    size={20}
                    strokeWidth={2}
                    className="text-slate transition-transform group-open:rotate-180"
                  />
                </summary>
                <div className="border-t border-line px-4 py-4 md:px-5">
                  <ol className="ml-5 flex list-decimal flex-col gap-2 text-ink marker:font-semibold marker:text-au-red">
                    {guide.steps.map((step) => (
                      <li key={step} className="pl-1">
                        {step}
                      </li>
                    ))}
                  </ol>
                  {guide.tip && (
                    <p className="mt-3 rounded-lg bg-blue-tint px-3 py-2 text-[0.9375rem] text-ink">
                      <span className="font-semibold">Tip: </span>
                      {guide.tip}
                    </p>
                  )}
                </div>
              </details>
            </Card>
          );
        })}
      </ul>
      <p className="mt-6 text-[0.9375rem] text-slate">
        Still stuck? Ask a Super admin in the sports office.
      </p>
      <p className="mt-2 text-[0.9375rem]">
        <Link
          to="/privacy"
          className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
        >
          How we use your data
        </Link>
      </p>
    </div>
  );
}
