import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { homePathFor, owesTerms, studentStage, waitingOwesTerms } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Checkbox, PageHeader, Skeleton } from '@/components/ui';
import { acceptTerms } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { useTerms } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';

/** The public privacy notice (#103, `features/privacy/PrivacyPage.tsx`). */
export const PRIVACY_NOTICE_PATH = '/privacy';

/**
 * Terms and conditions (#150, decision G27): the short versioned page the photos step links to.
 * The rules and their version come from `GET /terms` (hard-coded on the server until Super admins
 * can publish them, R3), shown as plain text, never HTML; the student ticks "I have read and agree"
 * on the photos step. It is also the rules gate (R6): an approved student who owes the current
 * terms (e.g. after a renewal at the desk) is sent here, ticks the box and agrees
 * (`POST /me/terms`) before they can book again. A student still waiting for their ID check when
 * new rules are published agrees here too, without new photos (decided 16 Dec 2026, #86), and goes
 * back to /pending.
 */
export default function TermsPage() {
  const terms = useTerms();
  const { me } = useSession();
  const gate = me ? owesTerms(me) : false;
  const waiting = me ? waitingOwesTerms(me) : false;
  const firstTime = me ? studentStage(me) === 'needs_onboarding' : false;

  return (
    <div>
      <PageHeader
        title="Terms and conditions"
        subtitle={terms.data ? `Version ${terms.data.version}` : undefined}
      />

      {terms.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
          <Skeleton className="h-6 rounded-lg" />
        </div>
      ) : terms.error ? (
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
      ) : (
        <>
          <p className="text-ink">To book and play on AU courts, you agree that:</p>
          <ul aria-label="The rules" className="mt-3 flex flex-col gap-3">
            {terms.data.rules.map((rule, index) => (
              <li
                key={`${index}-${rule}`}
                className="flex items-start gap-3 text-[1.0625rem] text-ink"
              >
                <Check
                  aria-hidden="true"
                  size={20}
                  strokeWidth={2.5}
                  className="mt-1 shrink-0 text-green"
                />
                <span>{rule}</span>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-[0.9375rem] text-slate">
            How we use your details and ID photos, and how to ask us to delete them, is in the{' '}
            <Link
              to={PRIVACY_NOTICE_PATH}
              className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
            >
              privacy notice
            </Link>
            .
          </p>
          {(gate || waiting) && (
            <AcceptTerms version={terms.data.version} waiting={waiting} firstTime={firstTime} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * The rules gate (R6): tick, agree, and go back to booking; a waiting student (#86) goes back to
 * /pending with their photos and place in the queue kept; a new student (#86) goes on to Your
 * details.
 */
function AcceptTerms({
  version,
  waiting,
  firstTime,
}: {
  version: string;
  waiting: boolean;
  firstTime: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A double tap lands before `isPending` re-renders the button: one POST, one audit row.
  const sending = useRef(false);
  const accept = useMutation({
    mutationFn: () => acceptTerms({ terms_accepted: true, terms_version: version }),
    onSuccess: (me: Me) => {
      queryClient.setQueryData(queryKeys.me, me);
      void navigate(homePathFor(me), { replace: true });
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
      className="mt-6 flex flex-col gap-3 rounded-xl border border-line bg-white p-4"
    >
      <h2 id="accept-terms-title" className="text-lg font-bold text-ink">
        {firstTime
          ? 'Agree to the rules to get started'
          : waiting
            ? 'Agree to the new rules'
            : 'Please agree to keep booking'}
      </h2>
      <p className="text-[0.9375rem] text-slate">
        {firstTime
          ? 'Read the rules above and agree before you send your details and ID card.'
          : waiting
            ? "The rules have changed since you sent your ID. Read them above and agree, so the sports office can approve you. You don't need to send your photos again, and you keep your place in the queue."
            : 'Your access was renewed, or the rules have changed. Read them above and agree before your next booking.'}
      </p>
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
