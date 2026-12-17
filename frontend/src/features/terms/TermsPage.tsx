import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { homePathFor, studentStage } from '@/auth/stage';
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
 * Terms and conditions (#150, decision G27; ADR-013): the short versioned page of rules. They come
 * from `GET /terms` (the Super admin edits them on Rules & regulations), shown as plain text,
 * never HTML. Every student may read them. The sports office decided on 14 Dec 2026 that a student
 * accepts them after every ID approval or renewal, before they can book: an approved student who
 * has not accepted the current version (`needs_terms`) is sent here, ticks "I have read and
 * agree" and agrees (`POST /me/terms`); `POST /bookings` is `403 TERMS_NOT_ACCEPTED` until then.
 */
export default function TermsPage() {
  const terms = useTerms();
  const { me } = useSession();
  const gate = me ? studentStage(me) === 'needs_terms' : false;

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
          {gate && <AcceptTerms version={terms.data.version} />}
        </>
      )}
    </div>
  );
}

/** Tick, agree, and go on to booking (`POST /me/terms`, ADR-013). */
function AcceptTerms({ version }: { version: string }) {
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
        Your ID is approved: agree to the rules to book
      </h2>
      <p className="text-[0.9375rem] text-slate">
        Read the rules above and agree before your next booking. You do this each time your ID is
        approved or renewed, and when the rules change.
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
