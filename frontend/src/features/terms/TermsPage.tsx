// Playfair Display headings and the app's body font (Source Sans 3) for the text, like every other
// page. Roboto, used here until 22 Dec 2026, was a third font with no bold loaded (raters).
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { safeNextPath } from '@/auth/next';
import {
  agreementChange,
  homePathFor,
  mustAcceptBeforePhotos,
  owesTerms,
  staffMayBook,
  studentStage,
  type AgreementChange as Change,
  type StudentStage,
} from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { BackLink } from '@/components/BackLink';
import { Banner, Button, Checkbox, Skeleton } from '@/components/ui';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { cn } from '@/lib/cn';
import { ApiError } from '@/lib/api/client';
import { acceptTerms } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { useTerms } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import { isStaffRole } from '@/lib/api/types';
import type { Me } from '@/lib/api/types';
import { formatLongDate } from '@/lib/time';

/** The public privacy notice (#103, `features/privacy/PrivacyPage.tsx`). */
export const PRIVACY_NOTICE_PATH = '/privacy';

/**
 * Terms and conditions (#150, decision G27; ADR-014): the short versioned page of rules. They come
 * from `GET /terms` (the Super admin edits them on Rules & regulations), shown as plain text,
 * never HTML. Every student may read them. The sports office decided on 18 Dec 2026 that the rules
 * are part of the application and come BEFORE the ID photos, every time: on first sign-in, when
 * sending new photos after a rejection and at every renewal. A student who has not accepted the
 * current version (`terms.must_accept`) ticks "I have read and agree" here and agrees
 * (`POST /me/terms`), then goes on to the photos (the page that sent them, `?next=`). Approval
 * does not bring them back here; only new rules do (a waiting or approved student agrees again,
 * keeping their place in the queue or going back to booking). `POST /onboarding` and
 * `POST /bookings` are `403 TERMS_NOT_ACCEPTED` until they have agreed.
 *
 * Staff who book courts for themselves (ADR-017, 19 Dec 2026) agree here too, before their first
 * booking and again when new rules are published, and then go back to the booking page (`?next=`).
 *
 * The same tick agrees to the privacy notice (product owner, 22 Dec 2026, amending ADR-019): a new
 * notice brings everyone back here before their next booking (`terms.must_accept`), the gate says
 * what changed and links to the notice, and `POST /me/terms` sends the notice version too.
 *
 * "Back" (22 Dec 2026) returns to the page the person came from, else to their home page. For an
 * approved student it now reads "Back to sports booking" and goes straight to `/book` (#386):
 * coming here from profile used to send them back to profile, not to the booking page they were
 * on their way to. It is left out while a student cannot leave until they agree (`owesTerms`):
 * every other page would send them straight back here. The account menu (Sign out) stays.
 */
export default function TermsPage() {
  const terms = useTerms();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Try again goes once it works: focus moves to the heading, not <body>; one that fails says
  // "still" (review of #354).
  const retry = useLoadFailure(terms);
  const { me } = useSession();
  const gate = me ? mustAcceptBeforePhotos(me) : false;
  const stage = me && gate ? gateKey(me) : null;
  const blocked = me ? !staffMayBook(me) && owesTerms(me) : true;
  const change = me?.terms ? agreementChange(me.terms) : 'rules';
  const agreedBefore = stage === 'pending' || stage === 'approved';
  // Only the privacy notice changed: the student agreed to these rules already, so the agreement
  // comes first, not after a 2,400px page of rules they know (raters, 22 Dec 2026).
  const acceptFirst = agreedBefore && change === 'privacy';

  return (
    <article className="mx-auto max-w-[42rem] font-au-body text-ink">
      {!blocked &&
        (me && isStaffRole(me.role) ? (
          <BackLink fallback={homePathFor(me)} className="mb-3" />
        ) : (
          <BackLink
            direct
            fallback={homePathFor(me)}
            label={homePathFor(me) === '/book' ? 'Back to sports booking' : 'Back'}
            className="mb-3"
          />
        ))}
      <header className="border-b border-line pb-5">
        <p className="text-sm font-medium text-au-red">Ahmedabad University · Sports</p>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mt-2 font-display text-[2rem] leading-[1.15] font-semibold text-ink focus:outline-none md:text-[2.5rem]"
        >
          Terms and conditions
        </h1>
        {terms.data && (
          <p className="mt-2 text-sm text-slate">Last updated {lastUpdated(terms.data.version)}</p>
        )}
      </header>
      {/* The rules changed too: say so at the top and point to the agreement at the end. */}
      {terms.data && gate && agreedBefore && !acceptFirst && (
        <p className="mt-5 border-l-2 border-au-red pl-3 text-[0.9375rem] leading-[1.6] text-charcoal">
          {change === 'both'
            ? 'The rules and the privacy notice have changed.'
            : 'The rules have changed.'}{' '}
          Read them below, then{' '}
          <a
            href="#accept-terms-title"
            className="inline-flex min-h-6 items-center font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px] hover:decoration-au-red"
          >
            agree at the end of the page
          </a>
          .
        </p>
      )}
      {terms.data && gate && stage && me?.terms && acceptFirst && (
        <AcceptTerms
          version={terms.data.version}
          privacyVersion={me.terms.privacy_current_version}
          stage={stage}
          change={change}
          first
        />
      )}

      {/* The error only when there are no rules to show: a refresh that fails (offline, on focus;
          `staleTime` 0) keeps the rules and the tick in the agree form (review of #354). It stays
          while they are asked for again, by Try again or on their own (no skeleton in its place). */}
      {retry.failed ? (
        <div className="mt-6">
          <Banner
            tone="danger"
            title={
              retry.failedAgain
                ? "The terms and conditions still didn't load."
                : "The terms and conditions didn't load."
            }
            text={getErrorMessage(retry.error)}
            action={<TryAgainButton retry={retry} focusTarget={() => headingRef.current} />}
          />
        </div>
      ) : !terms.data ? (
        <div className="mt-6 flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
        </div>
      ) : (
        <>
          <p className="mt-6 text-[1.0625rem] leading-[1.65]">
            To book and use the sports facilities on campus, you agree to the following:
          </p>
          {/* Numbered clauses, as in a university policy: easy to read and to refer to ("rule 5"). */}
          <ol aria-label="The rules" className="mt-4 border-t border-line">
            {terms.data.rules.map((rule, index) => (
              <li
                key={`${index}-${rule}`}
                // minmax(0, 1fr): a long word (a pasted link) wraps instead of widening the page.
                className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2 border-b border-line py-3.5 text-[1.0625rem] leading-[1.65]"
              >
                <span aria-hidden="true" className="font-medium text-au-red tabular-nums">
                  {index + 1}.
                </span>
                <span className="min-w-0 wrap-anywhere">{rule}</span>
              </li>
            ))}
          </ol>
          <p className="mt-6 text-[0.9375rem] leading-[1.6] text-charcoal">
            How we use your details and ID photos, and how to ask us to delete them, is set out in
            the{' '}
            <Link
              to={PRIVACY_NOTICE_PATH}
              // 24px tall at least (WCAG 2.5.8; raters: inline links were 18-21px).
              className="inline-flex min-h-6 items-center font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px] hover:decoration-au-red"
            >
              privacy notice
            </Link>
            .
          </p>
          {gate && stage && me?.terms && !acceptFirst && (
            <AcceptTerms
              version={terms.data.version}
              privacyVersion={me.terms.privacy_current_version}
              stage={stage}
              change={change}
            />
          )}
        </>
      )}
    </article>
  );
}

/**
 * A version is the IST date it was published (`2026-12-21`, or `2026-12-21.2` for a second one that
 * day), so the page shows it as that date; anything else is shown as it is.
 */
function lastUpdated(version: string): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(version)?.[0];
  return day ? formatLongDate(day) : version;
}

/**
 * A waiting or approved student (staff too) is only back here because something changed, so the
 * gate says what: the rules (the copy below), the privacy notice, or both (22 Dec 2026).
 */
const CHANGED_COPY: Record<'pending' | 'approved', Record<Exclude<Change, 'rules'>, Copy>> = {
  pending: {
    privacy: {
      title: 'Agree to the new privacy notice',
      text: "The privacy notice has changed since you sent your ID. Read it and agree before your first booking. You don't need to send your photos again, and you keep your place in the queue.",
    },
    both: {
      title: 'Agree to the new rules and privacy notice',
      text: "The rules and the privacy notice have changed since you sent your ID. Read them and agree before your first booking. You don't need to send your photos again, and you keep your place in the queue.",
    },
  },
  approved: {
    privacy: {
      title: 'Please agree to the new privacy notice',
      text: 'The privacy notice has changed. Read it and agree to carry on: booking and your bookings open again once you do.',
    },
    both: {
      title: 'Please agree to the new rules and privacy notice',
      text: 'The rules and the privacy notice have changed. Read them above and agree to carry on: booking and your bookings open again once you do.',
    },
  },
};

function gateCopy(stage: GateKey, change: Change): Copy {
  if (change !== 'rules' && (stage === 'pending' || stage === 'approved')) {
    return CHANGED_COPY[stage][change];
  }
  return GATE_COPY[stage];
}

interface Copy {
  title: string;
  text: string;
}

/**
 * A 400 `INVALID_ONBOARDING` here means a version changed while the page was open; the server's
 * sentence says which ("The privacy notice has changed. Please read it again..."), so it is shown
 * rather than the generic "Some of your details are missing" (22 Dec 2026). It is rendered as
 * text, never HTML.
 */
function acceptErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'INVALID_ONBOARDING' && error.message) {
    return error.message;
  }
  return getErrorMessage(error);
}

/** Who the gate is talking to: a student at their stage, or staff booking for the first time. */
type GateKey = StudentStage | 'staff_first';

/**
 * A staff member who has never agreed sees the first-booking copy; one who agreed to older rules
 * sees the approved student's "the rules have changed" copy (staff are always APPROVED).
 */
function gateKey(me: Me): GateKey {
  if (staffMayBook(me) && !me.terms?.accepted_version) return 'staff_first';
  return studentStage(me);
}

/** What the gate says at each stage (ADR-014, 18 Dec 2026; staff: ADR-017, 19 Dec 2026). */
const GATE_COPY: Record<GateKey, Copy> = {
  staff_first: {
    title: 'Agree to the rules before you book',
    text: "Everyone who plays on the University's courts agrees to the same rules, staff too. Read them above and agree, then book your court.",
  },
  needs_onboarding: {
    title: 'Agree to the rules to get started',
    text: 'Read the rules above and agree before you send your ID card photos.',
  },
  rejected: {
    title: 'Agree to the rules before you send new photos',
    text: 'You agree to the rules each time you send your ID card photos. Read them above and agree, then send your new photos.',
  },
  expired: {
    title: 'Agree to the rules to renew',
    text: 'You agree to the rules each time you renew. Read them above and agree, then send your new photos.',
  },
  pending: {
    title: 'Agree to the new rules',
    text: "The rules have changed since you sent your ID. Read them above and agree before your first booking. You don't need to send your photos again, and you keep your place in the queue.",
  },
  approved: {
    title: 'Please agree to the new rules',
    text: 'The rules have changed. Read them above and agree to carry on: booking and your bookings open again once you do.',
  },
};

/**
 * The rules gate: tick, agree (`POST /me/terms`, with the privacy notice version from `GET /me`)
 * and go on. A new, rejected or expired student goes on to the photos (`?next=`, else their own
 * page); a waiting student goes back to /pending with their photos and place in the queue kept;
 * an approved student goes back to booking. When a version changed meanwhile the server says so
 * (400) and the page reloads both, so the next tick agrees to the current ones.
 */
function AcceptTerms({
  version,
  privacyVersion,
  stage,
  change,
  first = false,
}: {
  version: string;
  privacyVersion: string;
  stage: GateKey;
  change: Change;
  /** At the top of the page (only the privacy notice changed), not after the rules. */
  first?: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A double tap lands before `isPending` re-renders the button: one POST, one audit row.
  const sending = useRef(false);
  const accept = useMutation({
    mutationFn: () =>
      acceptTerms({
        terms_accepted: true,
        terms_version: version,
        privacy_version: privacyVersion,
      }),
    onSuccess: (me: Me) => {
      queryClient.setQueryData(queryKeys.me, me);
      // After a successful acceptance the guards let the next page through; if it is not one the
      // student may open (e.g. a stale link), they land on their own page.
      void navigate(next ?? homePathFor(me), { replace: true });
    },
    onError: (e) => {
      sending.current = false;
      setError(acceptErrorMessage(e));
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms });
      // The privacy notice version comes with the session.
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });

  const send = () => {
    if (sending.current) return;
    sending.current = true;
    accept.mutate();
  };

  const copy = gateCopy(stage, change);
  const privacyOwed = change !== 'rules' && (stage === 'pending' || stage === 'approved');

  return (
    <section
      aria-labelledby="accept-terms-title"
      className={cn(
        'flex flex-col gap-3 border-au-red',
        first ? 'mt-6 border-l-2 pl-4' : 'mt-8 border-t-2 pt-5',
      )}
    >
      <h2 id="accept-terms-title" className="font-display text-xl font-semibold text-ink">
        {copy.title}
      </h2>
      <p className="text-[0.9375rem] leading-[1.6] text-charcoal">{copy.text}</p>
      {privacyOwed && (
        <p>
          <Link
            to={PRIVACY_NOTICE_PATH}
            className="inline-flex min-h-11 items-center font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px] hover:decoration-au-red"
          >
            Read the privacy notice
          </Link>
        </p>
      )}
      {error && <Banner tone="danger" text={error} />}
      <Checkbox
        label="I have read and agree to the terms and conditions and the privacy notice."
        checked={ticked}
        onChange={(event) => {
          setTicked(event.target.checked);
          setError(null);
        }}
      />
      <div>
        <Button disabled={!ticked} loading={accept.isPending} onClick={send}>
          Agree and continue
        </Button>
      </div>
    </section>
  );
}
