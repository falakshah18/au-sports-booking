import {
  Check,
  CircleAlert,
  CircleHelp,
  Clock,
  FileText,
  LogOut,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Skeleton } from '@/components/ui';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { useQuota, useSports } from '@/lib/api/queries';
import type { Me, VerificationStatus } from '@/lib/api/types';
import { initialsOf } from '@/lib/initials';
import { cn } from '@/lib/cn';
import { renewalEvery } from '@/lib/renewal';
import { formatLongDate } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { bookingRules } from './bookingRules';

/** Where to get help (AU Sports Handbook 2026-27): the University Centre Help Desk and the Sports Office. */
const HELP_PHONE = '079 6191 1001';
const SPORTS_EMAIL = 'sports@ahduni.edu.in';

/** A white card with a hairline border: the panels of the student pages. */
const CARD = 'rounded-au border border-line bg-white';

/** The ID check in words, with its colour (words first: the colour only backs them up). */
const ID_STATUS: Record<VerificationStatus, { label: string; tone: string; icon: LucideIcon }> = {
  APPROVED: { label: 'Approved', tone: 'text-green', icon: Check },
  PENDING: { label: 'Waiting for a check', tone: 'text-amber', icon: Clock },
  REVOKED: { label: 'Not approved', tone: 'text-danger', icon: CircleAlert },
  EXPIRED: { label: 'Ended', tone: 'text-danger', icon: CircleAlert },
};

const ROW_LINK =
  'flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-[0.9375rem] leading-6 ' +
  'hover:bg-paper focus-visible:bg-paper';

/**
 * S12 Profile in AU Native (handoff SPEC §4.9): who you are, your ID check, terms, the booking
 * rules, where to get help, the terms and privacy pages, and Sign out.
 */
export default function ProfilePage() {
  const { me, signOut } = useSession();
  if (!me) return null;

  return (
    // The same column as My bookings, so the title does not jump sideways between the tabs; on a
    // desktop it starts at the left like Book (raters, 22 Dec 2026).
    <div className="mx-auto max-w-2xl lg:mx-0">
      <h1 className="font-display text-[2rem] leading-[1.1] font-normal tracking-[-0.01em] text-ink lg:text-[2.5rem]">
        Profile
      </h1>

      <div className={cn(CARD, 'mt-4 flex items-center gap-3.5 p-4')}>
        <span
          aria-hidden="true"
          className="grid size-14 shrink-0 place-items-center rounded-au bg-au-red font-display text-[1.375rem] text-white"
        >
          {initialsOf(me.full_name)}
        </span>
        <div className="min-w-0">
          {/* Breaks between words; inside a word only when it can't fit ("Venkatasubrama-"). */}
          <h2 className="font-display text-[1.375rem] leading-[1.15] font-normal break-words text-ink">
            {me.full_name}
          </h2>
          <p className="mt-0.5 text-[0.90625rem] wrap-anywhere text-slate">{me.email}</p>
        </div>
      </div>

      <Details me={me} />
      <RulesSection me={me} />

      <div className={cn(CARD, 'mt-6 grid grid-cols-[24px_1fr] gap-2.5 p-4')}>
        <CircleHelp aria-hidden="true" size={20} strokeWidth={1.7} className="mt-0.5 text-ink" />
        <div>
          <h2 className="text-[0.9375rem] font-semibold text-ink">Need a hand?</h2>
          <p className="mt-0.5 text-[0.875rem] leading-[1.5] text-slate">
            Ask about a court, a closure or your ID check at the University Centre Help Desk,{' '}
            <a
              href={`tel:+91${HELP_PHONE.replace(/\s/g, '').slice(1)}`}
              className="inline-flex min-h-6 items-center font-medium whitespace-nowrap text-au-red hover:underline"
            >
              {HELP_PHONE}
            </a>
            , or email{' '}
            <a
              href={`mailto:${SPORTS_EMAIL}`}
              // 24px tall at least (WCAG 2.5.8; raters: 18-21px).
              className="inline-flex min-h-6 items-center font-medium wrap-anywhere text-au-red hover:underline"
            >
              {SPORTS_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>

      <ul className={cn(CARD, 'mt-3 divide-y divide-line overflow-hidden')}>
        {/* #86: the same rules and regulations the student agreed to on the gate. */}
        <li>
          <Link to="/terms" className={cn(ROW_LINK, 'text-ink')}>
            <FileText aria-hidden="true" size={19} strokeWidth={1.7} className="shrink-0" />
            Terms and conditions
          </Link>
        </li>
        <li>
          <Link to="/privacy" className={cn(ROW_LINK, 'text-ink')}>
            <ShieldCheck aria-hidden="true" size={19} strokeWidth={1.7} className="shrink-0" />
            How we use your data
          </Link>
        </li>
        <li>
          <button
            type="button"
            onClick={() => void signOut()}
            className={cn(ROW_LINK, 'cursor-pointer font-semibold text-au-red')}
          >
            <LogOut aria-hidden="true" size={19} strokeWidth={1.7} className="shrink-0" />
            Sign out
          </button>
        </li>
      </ul>

      <p className="mt-7 text-center text-[0.8125rem] text-slate">
        Ahmedabad University Sports Booking
      </p>
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] items-baseline gap-x-2 px-4 py-3">
      <dt className="text-[0.875rem] text-slate">{label}</dt>
      <dd className="min-w-0 text-[0.9375rem] text-ink">{children}</dd>
    </div>
  );
}

function Details({ me }: { me: Me }) {
  const status = ID_STATUS[me.verification_status] ?? ID_STATUS.APPROVED;
  const StatusIcon = status.icon;
  const accepted = me.terms?.accepted_at;

  return (
    <dl aria-label="Your details" className={cn(CARD, 'mt-3 divide-y divide-line')}>
      <DetailRow label="ID check">
        <span className={cn('inline-flex items-center gap-1.5', status.tone)}>
          <StatusIcon aria-hidden="true" size={16} strokeWidth={2.4} className="shrink-0" />
          {status.label}
        </span>
        <span className="mt-1 block text-sm text-slate">
          {me.verified_until ? (
            <>
              Valid until{' '}
              <time dateTime={me.verified_until}>{formatLongDate(me.verified_until)}</time>
            </>
          ) : (
            'No end date'
          )}
        </span>
        {/* TODO(contract): expiry_reminder_days isn't in GET /me settings, so no day count here. */}
        <span className="mt-1 block text-[0.84375rem] leading-[1.4] text-slate">
          Everyone renews their ID check {renewalEvery(me.settings.verification_validity_months)}.
          {me.verified_until && " We'll email you a reminder before yours ends."}
        </span>
      </DetailRow>
      {me.terms && (
        <DetailRow label="Terms">
          {accepted ? (
            <>
              {/* One date style on the page, like "Valid until 30 June 2027". */}
              Agreed on <time dateTime={accepted}>{formatLongDate(accepted)}</time>
            </>
          ) : (
            'Not agreed yet'
          )}
        </DetailRow>
      )}
    </dl>
  );
}

function RulesSection({ me }: { me: Me }) {
  const quota = useQuota();
  const sports = useSports();
  // GET /me/quota/today failed: say so in the limit's place, with Try again, instead of leaving
  // "Up to N bookings a day" out without a word (F-10, cross-browser QA 25 Dec 2026).
  const quotaLoad = useLoadFailure(quota);
  const list = useRef<HTMLUListElement>(null);
  const loading = quota.isPending || sports.isPending;
  const rules = bookingRules({ settings: me.settings, quota: quota.data, sports: sports.data });

  return (
    <section className="mt-6" aria-labelledby="booking-rules-title">
      <h2 id="booking-rules-title" className="text-[0.9375rem] font-semibold text-ink">
        How booking works
      </h2>
      <ul
        ref={list}
        className={cn(CARD, 'mt-2 divide-y divide-line')}
        aria-busy={loading || undefined}
      >
        {quotaLoad.failed && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-[0.9375rem] leading-[1.45] text-amber">
            <span>
              {quotaLoad.failedAgain
                ? "Still couldn't load your daily booking limit."
                : "Couldn't load your daily booking limit."}
            </span>
            {/* Once it loads, focus goes to the limit, now first in the list. */}
            <TryAgainButton
              retry={quotaLoad}
              focusTarget={() => list.current?.querySelector('li')}
            />
          </li>
        )}
        {rules.map((rule) => (
          <li key={rule.key} className="px-4 py-3 text-[0.9375rem] leading-[1.45] text-ink">
            {rule.text}
          </li>
        ))}
      </ul>
      {loading && <Skeleton lines={2} className="mt-3" />}
    </section>
  );
}
