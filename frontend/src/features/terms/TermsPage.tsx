// AU's web typography (ahduni.edu.in): Playfair Display headings, Roboto text. Roboto is loaded with
// this page only; Zarah and Bliss 2, AU's print faces, are licensed and not available for the web.
import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/latin-500.css';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { safeNextPath } from '@/auth/next';
import {
  homePathFor,
  mustAcceptBeforePhotos,
  staffMayBook,
  studentStage,
  type StudentStage,
} from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Checkbox, Skeleton } from '@/components/ui';
import { acceptTerms } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { useTerms } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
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
 */
export default function TermsPage() {
  const terms = useTerms();
  const { me } = useSession();
  const gate = me ? mustAcceptBeforePhotos(me) : false;
  const stage = me && gate ? gateKey(me) : null;
  const staff = me ? staffMayBook(me) : false;

  return (
    <article className="mx-auto max-w-[42rem] font-au-body text-ink">
      <header className="border-b border-line pb-5">
        <p className="text-sm font-medium text-au-red">Ahmedabad University · Sports</p>
        <h1 className="mt-2 font-display text-[2rem] leading-[1.15] font-semibold text-ink md:text-[2.5rem]">
          Terms and conditions
        </h1>
        {terms.data && (
          <p className="mt-2 text-sm text-slate">Last updated {lastUpdated(terms.data.version)}</p>
        )}
      </header>

      {terms.isPending ? (
        <div className="mt-6 flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
        </div>
      ) : terms.error ? (
        <div className="mt-6">
          <Banner
            tone="danger"
            title="The terms and conditions didn't load."
            text={getErrorMessage(terms.error)}
            action={
              <Button size="sm" variant="secondary" onClick={() => void terms.refetch()}>
                Try again
              </Button>
            }
          />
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
                className="grid grid-cols-[2rem_1fr] gap-x-2 border-b border-line py-3.5 text-[1.0625rem] leading-[1.65]"
              >
                <span aria-hidden="true" className="font-medium text-au-red tabular-nums">
                  {index + 1}.
                </span>
                <span>{rule}</span>
              </li>
            ))}
          </ol>
          <p className="mt-6 text-[0.9375rem] leading-[1.6] text-charcoal">
            How we use your details and ID photos, and how to ask us to delete them, is set out in
            the{' '}
            <Link
              to={PRIVACY_NOTICE_PATH}
              className="font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px] hover:decoration-au-red"
            >
              privacy notice
            </Link>
            .
          </p>
          {gate && stage && <AcceptTerms version={terms.data.version} stage={stage} />}
          {staff && (
            <p className="mt-4">
              <Link
                to="/admin"
                className="inline-flex min-h-11 items-center font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px]"
              >
                Back to the sports office
              </Link>
            </p>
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
const GATE_COPY: Record<GateKey, { title: string; text: string }> = {
  staff_first: {
    title: 'Agree to the rules before you book',
    text: 'Everyone who plays on AU courts agrees to the same rules, staff too. Read them above and agree, then book your court.',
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
    text: 'The rules have changed. Read them above and agree before your next booking.',
  },
};

/**
 * The rules gate: tick, agree (`POST /me/terms`) and go on. A new, rejected or expired student
 * goes on to the photos (`?next=`, else their own page); a waiting student goes back to /pending
 * with their photos and place in the queue kept; an approved student goes back to booking.
 */
function AcceptTerms({ version, stage }: { version: string; stage: GateKey }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A double tap lands before `isPending` re-renders the button: one POST, one audit row.
  const sending = useRef(false);
  const accept = useMutation({
    mutationFn: () => acceptTerms({ terms_accepted: true, terms_version: version }),
    onSuccess: (me: Me) => {
      queryClient.setQueryData(queryKeys.me, me);
      // After a successful acceptance the guards let the next page through; if it is not one the
      // student may open (e.g. a stale link), they land on their own page.
      void navigate(next ?? homePathFor(me), { replace: true });
    },
    onError: (e) => {
      sending.current = false;
      setError(getErrorMessage(e));
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms });
    },
  });

  const send = () => {
    if (sending.current) return;
    sending.current = true;
    accept.mutate();
  };

  return (
    <section
      aria-labelledby="accept-terms-title"
      className="mt-8 flex flex-col gap-3 border-t-2 border-au-red pt-5"
    >
      <h2 id="accept-terms-title" className="font-display text-xl font-semibold text-ink">
        {GATE_COPY[stage].title}
      </h2>
      <p className="text-[0.9375rem] leading-[1.6] text-charcoal">{GATE_COPY[stage].text}</p>
      {error && <Banner tone="danger" text={error} />}
      <Checkbox
        label="I have read and agree to the terms and conditions."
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
