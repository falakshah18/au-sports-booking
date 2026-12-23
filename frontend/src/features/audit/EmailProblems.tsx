import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Banner, Button, Card, Skeleton, useToast } from '@/components/ui';
import { useCan } from '@/auth/useSession';
import { whenLabel } from '@/features/history/dates';
import { getEmailOutboxSummary, listEmailOutbox, retryEmail } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { queryKeys } from '@/lib/api/queryKeys';
import { usePollWhileOnline } from '@/lib/polling';
import { useSingleFlight } from '@/lib/useSingleFlight';
import { delayedText, emailProblems, failedText, jobLine, templateLabel } from './emailCopy';

/**
 * Email problems (Super admin, top of the Activity log): a warning when emails failed or are
 * delayed, the list of failed ones with "Try again", and each daily job's last run. Renders
 * nothing for anyone without `view_audit_log` (the API says 403 too).
 */
export function EmailProblems() {
  const canView = useCan('view_audit_log');
  const canRetry = useCan('manage_setup');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const refetchInterval = usePollWhileOnline(60_000); // paused offline (lib/polling.ts)

  const summary = useQuery({
    queryKey: [...queryKeys.admin.emailOutbox, 'summary'],
    queryFn: ({ signal }) => getEmailOutboxSummary({ signal }),
    enabled: canView,
    refetchInterval,
  });
  const problems = summary.data ? emailProblems(summary.data, summary.dataUpdatedAt) : null;
  const failed = useQuery({
    queryKey: [...queryKeys.admin.emailOutbox, 'failed'],
    queryFn: ({ signal }) => listEmailOutbox({ status: 'FAILED', page_size: 50 }, { signal }),
    enabled: canView && open,
  });
  const retry = useMutation({
    mutationFn: (id: string) => retryEmail(id),
    onSuccess: () => {
      toast.show({ tone: 'success', message: 'Trying that email again.' });
      // The retry is audited (EMAIL_RETRIED), so the Activity log below changes too.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.emailOutbox }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
      ]);
    },
    onError: (error) => toast.show({ tone: 'danger', message: getErrorMessage(error) }),
  });
  // One retry however fast the taps (raters, 22 Dec 2026: a double tap sent two).
  const flight = useSingleFlight(retry.isPending);

  if (!canView) return null;
  if (summary.isPending) return <Skeleton className="mb-5 h-14 rounded-au" />;
  if (summary.error) {
    return (
      <Banner
        className="mb-5"
        tone="danger"
        title="We couldn't check for email problems"
        text={getErrorMessage(summary.error)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void summary.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }

  const nowMs = summary.dataUpdatedAt;
  return (
    <section aria-label="Email problems" className="mb-5 flex flex-col gap-3">
      {problems && (
        <Banner
          tone="warn"
          title={problems.failed > 0 ? failedText(problems.failed) : undefined}
          text={problems.delayedMins !== null ? delayedText(problems.delayedMins) : undefined}
          action={
            problems.failed > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? 'Hide emails' : 'See emails'}
              </Button>
            ) : undefined
          }
        />
      )}
      {open && (
        <Card padding="none" className="overflow-hidden">
          {failed.isPending ? (
            <Skeleton className="h-20" />
          ) : failed.error ? (
            <p className="px-4 py-3 text-danger" role="alert">
              {getErrorMessage(failed.error)}
            </p>
          ) : failed.data.items.length === 0 ? (
            <p className="px-4 py-3 text-charcoal">No failed emails.</p>
          ) : (
            <>
              <ul aria-label="Emails that couldn't be sent">
                {failed.data.items.map((email) => (
                  <li
                    key={email.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-3 first:border-t-0"
                  >
                    {/* Full width on a phone, so the button goes under the text (raters). */}
                    <div className="min-w-0 flex-1 basis-full sm:basis-0">
                      <p className="text-ink">
                        <span className="font-semibold">{templateLabel(email.template)}</span> to{' '}
                        {/* inline-block: a short address moves to the next line whole instead of
                            breaking at its hyphen; only one longer than the line breaks inside. */}
                        <span className="inline-block max-w-full wrap-anywhere">
                          {email.to_email}
                        </span>
                      </p>
                      <p className="text-[0.9375rem] text-slate">
                        <time dateTime={email.created_at}>{whenLabel(email.created_at)}</time>
                        {email.last_error_summary ? ` · ${email.last_error_summary}` : ''}
                      </p>
                    </div>
                    {canRetry && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={retry.isPending && retry.variables === email.id}
                        onClick={() =>
                          flight.run((done) => retry.mutate(email.id, { onSettled: done }))
                        }
                      >
                        Try again
                        <span className="sr-only">
                          {' '}
                          sending the {templateLabel(email.template)} email to {email.to_email}
                        </span>
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {failed.data.total > failed.data.items.length && (
                <p className="border-t border-line px-4 py-3 text-[0.9375rem] text-slate">
                  Showing the newest {failed.data.items.length} of {failed.data.total}.
                </p>
              )}
            </>
          )}
        </Card>
      )}
      {summary.data.jobs.length > 0 && (
        <ul className="text-[0.9375rem] text-slate" aria-label="Daily jobs">
          {summary.data.jobs.map((job) => (
            <li
              key={job.job_name}
              className={job.status === 'FAILED' ? 'font-semibold text-danger' : undefined}
            >
              {jobLine(job, nowMs)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
