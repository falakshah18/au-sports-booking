import { Lock } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  PageHeader,
  Skeleton,
  Textarea,
  useToast,
} from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import { formatShortDate } from '@/lib/time';
import { useAdminTerms, usePublishTerms } from './queries';
import { rulesFromText, rulesProblem, sameRules, textFromRules, withoutLocked } from './rulesModel';

/**
 * Rules & regulations (Super admin; R3, decided 14 Dec 2026): the text every student agrees to,
 * one rule per line, with a preview of what students read. Publishing a change makes a new version,
 * so every student sees the agreement again at their next sign-in (and cannot book until they
 * agree). Locked rules (none since #291, 19 Dec 2026) would show first, outside the editor,
 * and be kept by the API in every version. Each publication names the version the draft was started
 * on: when someone else published since, the API refuses it (`409 TERMS_VERSION_CHANGED`) and the
 * page keeps the draft and offers to reload (decided 16 Dec 2026).
 */
export default function RulesPage() {
  const toast = useToast();
  const terms = useAdminTerms();
  const publish = usePublishTerms();
  const [draft, setDraft] = useState<string | null>(null);
  /** The version the draft was started on (a refetch while editing must not move it). */
  const [draftBase, setDraftBase] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  /**
   * Set from the first tap until the request settles: `publish.isPending` (and the loading button)
   * only arrive with the next render, too late for a fast second tap.
   */
  const sending = useRef(false);

  if (terms.isPending) {
    return (
      <div>
        <PageHeader title="Rules & regulations" />
        <Skeleton className="h-64 rounded-au" />
      </div>
    );
  }
  if (terms.error) {
    return (
      <div>
        <PageHeader title="Rules & regulations" />
        <Banner
          tone="danger"
          title="We couldn't load the rules & regulations"
          text={getErrorMessage(terms.error)}
          action={
            <Button size="sm" variant="secondary" onClick={() => void terms.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  const current = terms.data;
  const text = draft ?? textFromRules(current.rules);
  const lines = rulesFromText(text);
  const rules = withoutLocked(lines, current.locked_rules);
  const problem = rulesProblem(lines) ?? rulesProblem(rules);
  const unchanged = sameRules(rules, current.rules);
  const basedOn = draft !== null && draftBase !== null ? draftBase : current.version;
  /** Someone else published since this draft was started: refused by the API, or seen on a refetch. */
  const stale = isApiError(publish.error, 'TERMS_VERSION_CHANGED') || basedOn !== current.version;

  function edit(text: string | null) {
    publish.reset();
    if (text !== null && draft === null) setDraftBase(current.version);
    if (text === null) setDraftBase(null);
    setDraft(text);
  }

  async function reload() {
    setReloading(true);
    const fresh = await terms.refetch();
    setReloading(false);
    if (fresh.data) {
      publish.reset();
      // The draft stays; it is now based on the version just loaded.
      setDraftBase(draft !== null ? fresh.data.version : null);
    }
  }

  function submit() {
    if (sending.current) return;
    sending.current = true;
    publish.mutate(
      { rules, basedOn },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: ({ terms: published, created }) => {
          setConfirming(false);
          setDraft(null);
          setDraftBase(null);
          // A 200 means the API found the rules identical to the current ones: nothing published.
          toast.show(
            created
              ? {
                  tone: 'success',
                  message: `Published version ${published.version}. Students will agree to it at their next sign-in.`,
                }
              : { tone: 'neutral', message: 'The rules are unchanged, so nothing was published.' },
          );
        },
        onError: () => setConfirming(false),
      },
    );
  }

  return (
    <div>
      <PageHeader
        title="Rules & regulations"
        titleRef={titleRef}
        subtitle="What students agree to before they book: the booking rules and the sports rules. Changing them asks every student to agree again at their next sign-in."
      />
      <p className="mb-4 text-slate">
        Version {current.version}
        {current.published_at
          ? `, published ${formatShortDate(current.published_at)}${
              current.published_by_name ? ` by ${current.published_by_name}` : ''
            }`
          : ' (the first version)'}
        .
      </p>
      {stale ? (
        <Banner
          tone="warn"
          className="mb-5"
          title="Not published"
          text="Someone else published new rules since you opened this page. Reload to see them; your changes stay in the editor."
          action={
            <Button size="sm" variant="secondary" loading={reloading} onClick={() => void reload()}>
              Reload the rules
            </Button>
          }
        />
      ) : publish.error && !confirming ? (
        <Banner
          tone="danger"
          className="mb-5"
          title="Not published"
          text={getErrorMessage(publish.error)}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="rules-edit-title">
          <h2 id="rules-edit-title" className="mb-2 text-[1.0625rem] font-semibold text-ink">
            Edit
          </h2>
          {current.locked_rules.length > 0 ? (
            <div className="mb-4 rounded-au border border-line bg-canvas p-4">
              <p className="font-semibold text-ink">
                Always shown first. You can't edit or remove it.
              </p>
              <ul aria-label="Rules that are always kept" className="mt-2 flex flex-col gap-2">
                {current.locked_rules.map((rule) => (
                  <li key={rule} className="flex items-start gap-2 text-ink">
                    <Lock
                      aria-hidden="true"
                      size={18}
                      strokeWidth={2.25}
                      className="mt-1 shrink-0 text-slate"
                    />
                    <span>{rule}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Textarea
            label="The rules"
            hint="One rule on each line. Plain text only."
            rows={14}
            value={text}
            error={draft !== null ? (problem ?? undefined) : undefined}
            onChange={(event) => edit(event.target.value)}
          />
          <div className="mt-4 flex flex-wrap gap-3">
            <Button
              disabled={problem !== null || unchanged || stale}
              onClick={() => {
                publish.reset();
                setConfirming(true);
              }}
            >
              Publish new version
            </Button>
            <Button
              variant="secondary"
              disabled={draft === null}
              onClick={() => {
                edit(null);
                // Discarding disables this button; put focus somewhere stable first.
                titleRef.current?.focus();
              }}
            >
              Discard changes
            </Button>
          </div>
        </section>

        <section aria-labelledby="rules-preview-title">
          <h2 id="rules-preview-title" className="mb-2 text-[1.0625rem] font-semibold text-ink">
            What students see
          </h2>
          <Card>
            <p className="text-[0.9375rem] text-ink">
              To book and use the sports facilities on campus, you agree to the following:
            </p>
            {/* The student terms page's numbered clauses, so the preview matches what they read. */}
            <ol aria-label="Preview of the rules" className="mt-3 border-t border-line">
              {[...current.locked_rules, ...rules].map((rule, index) => (
                <li
                  key={`${index}-${rule}`}
                  className="grid grid-cols-[1.75rem_1fr] gap-x-2 border-b border-line py-3 text-[0.9375rem] leading-[1.6] text-ink last:border-b-0"
                >
                  <span aria-hidden="true" className="font-medium text-au-red tabular-nums">
                    {index + 1}.
                  </span>
                  <span>{rule}</span>
                </li>
              ))}
            </ol>
          </Card>
        </section>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Publish new rules & regulations?"
        confirmLabel="Publish new version"
        cancelLabel="Keep editing"
        tone="default"
        loading={publish.isPending}
        onConfirm={submit}
        onCancel={() => setConfirming(false)}
        body={
          <>
            <p className="text-slate">
              Every student will see the agreement again at their next sign-in and cannot book until
              they agree. You can&apos;t undo this, but you can publish another version later.
            </p>
            {publish.error ? <Banner tone="danger" text={getErrorMessage(publish.error)} /> : null}
          </>
        }
      />
    </div>
  );
}
