import { Check } from 'lucide-react';
import { Link } from 'react-router';
import { Banner, Button, PageHeader, Skeleton } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { useTerms } from '@/lib/api/queries';

/**
 * The privacy notice (#103 adds the public `/privacy` page).
 * TODO(#103): this link has nowhere to go until that page exists.
 */
export const PRIVACY_NOTICE_PATH = '/privacy';

/**
 * Terms and conditions (#150, decision G27): the short versioned page the photos step links to.
 * The rules and their version come from `GET /terms` (hard-coded on the server until Super admins
 * can publish them, R3), shown as plain text, never HTML; the student ticks "I have read and agree"
 * on the photos step.
 */
export default function TermsPage() {
  const terms = useTerms();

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
        </>
      )}
    </div>
  );
}
