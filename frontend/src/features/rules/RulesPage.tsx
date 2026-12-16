import { Check, Lock } from 'lucide-react';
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
import { getErrorMessage } from '@/lib/api/errors';
import { formatShortDate } from '@/lib/time';
import { useAdminTerms, usePublishTerms } from './queries';
import { rulesFromText, rulesProblem, sameRules, textFromRules, withoutLocked } from './rulesModel';

/**
 * Rules & regulations (Super admin; R3, decided 14 Dec 2026): the text every student agrees to,
 * one rule per line, with a preview of what students read. Publishing a change makes a new version,
 * so every student sees the agreement again at their next sign-in (and cannot book until they
 * agree). The eligibility rule is locked (decided 16 Dec 2026, #89): shown first, outside the editor,
 * and kept by the API in every version.
 */
export default function RulesPage() {
  const toast = useToast();
  const terms = useAdminTerms();
  const publish = usePublishTerms();
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /**
   * Set from the first tap until the request settles: `publish.isPending` (and the loading button)
   * only arrive with the next render, too late for a fast second tap.
   */
  const sending = useRef(false);

  if (terms.isPending) {
    return (
      <div>
        <PageHeader title="Rules & regulations" />
        <Skeleton className="h-64 rounded-xl" />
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

  function submit() {
    if (sending.current) return;
    sending.current = true;
    publish.mutate(rules, {
      onSettled: () => {
        sending.current = false;
      },
      onSuccess: (published) => {
        setConfirming(false);
        setDraft(null);
        toast.show({
          tone: 'success',
          message: `Published version ${published.version}. Students will agree to it at their next sign-in.`,
        });
      },
      onError: () => setConfirming(false),
    });
  }

  return (
    <div>
      <PageHeader
        title="Rules & regulations"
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
      {publish.error && !confirming ? (
        <Banner
          tone="danger"
          className="mb-5"
          title="Not published"
          text={getErrorMessage(publish.error)}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="rules-edit-title">
          <h2 id="rules-edit-title" className="mb-2 text-lg font-bold text-ink">
            Edit
          </h2>
          {current.locked_rules.length > 0 ? (
            <div className="mb-4 rounded-xl border border-line bg-canvas p-4">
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
            onChange={(event) => {
              publish.reset();
              setDraft(event.target.value);
            }}
          />
          <div className="mt-4 flex flex-wrap gap-3">
            <Button
              disabled={problem !== null || unchanged}
              onClick={() => {
                publish.reset();
                setConfirming(true);
              }}
            >
              Publish new version
            </Button>
            <Button variant="secondary" disabled={draft === null} onClick={() => setDraft(null)}>
              Discard changes
            </Button>
          </div>
        </section>

        <section aria-labelledby="rules-preview-title">
          <h2 id="rules-preview-title" className="mb-2 text-lg font-bold text-ink">
            What students see
          </h2>
          <Card>
            <p className="text-ink">To book and play on AU courts, you agree that:</p>
            <ul aria-label="Preview of the rules" className="mt-3 flex flex-col gap-3">
              {[...current.locked_rules, ...rules].map((rule, index) => (
                <li key={`${index}-${rule}`} className="flex items-start gap-3 text-ink">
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
