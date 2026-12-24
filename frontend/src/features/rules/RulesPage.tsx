import { Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '@/auth/useSession';
import { UnsavedChangesGuard } from '@/components/UnsavedChangesGuard';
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
import { couldntRefresh } from '@/lib/api/queries';
import type { AdminTerms } from '@/lib/api/types';
import { formatShortDate } from '@/lib/time';
import { useLoadError } from '@/lib/useLoadError';
import { useSessionDraft } from '@/lib/useSessionDraft';
import { KeepFocus } from '@/features/settings/KeepFocus';
import { keepFocusOnPage, useRetry } from '@/features/settings/useRetry';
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
/** The unsaved draft, kept for the tab so a session that ends mid-edit does not lose it. */
interface RulesDraft {
  text: string;
  /** The version the draft was started on (a refetch while editing must not move it). */
  base: string;
  /** The rules of that version: a draft that reads the same changes nothing. */
  from: string[];
}

/** The rules a text would publish: one per line, without any copy of a locked rule. */
function rulesOf(text: string, locked: readonly string[]): string[] {
  return withoutLocked(rulesFromText(text), locked);
}

/** A kept draft as this page writes it (sessionStorage can hold anything). */
function isRulesDraft(value: unknown): value is RulesDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { text, base, from } = value as Partial<Record<keyof RulesDraft, unknown>>;
  return (
    typeof text === 'string' &&
    typeof base === 'string' &&
    Array.isArray(from) &&
    from.every((rule) => typeof rule === 'string')
  );
}

/**
 * The draft changes something: it reads differently from the version it was started on and from
 * the published rules (when they are known). Only such a draft is kept, restored, asked about on
 * leaving and marked out of date. One that reads the same (a letter typed and deleted, a blank
 * line, a trailing space) used to be kept and came back over a colleague's newer rules, and Reload
 * then Publish put the old rules back (review of #354, 24 Dec 2026).
 */
function changesSomething(draft: RulesDraft, current: AdminTerms | undefined): boolean {
  if (!isRulesDraft(draft)) return false;
  const rules = rulesOf(draft.text, current?.locked_rules ?? []);
  return !sameRules(rules, draft.from) && !(current && sameRules(rules, current.rules));
}

export default function RulesPage() {
  const toast = useToast();
  const terms = useAdminTerms();
  const publish = usePublishTerms();
  const { me } = useSession();
  const kept = useSessionDraft<RulesDraft>(me ? `rules:${me.id}` : null, (value) =>
    changesSomething(value, terms.data),
  );
  const [showRestored, setShowRestored] = useState(kept.restored);
  const [reloading, setReloading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * The version showing when the rules were last edited: while it is still the one showing, a
   * draft set back to where it started stays as typed. It gives way only on Reload, when another
   * version arrives, or on coming back to the page, never in the middle of typing (review of #354,
   * round 5: the editor swapped to a colleague's rules on the keystroke that read as the start).
   */
  const [touchedOn, setTouchedOn] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const tryAgain = useRetry(terms, titleRef);
  /** The load error, also while a refetch (Try again, reconnect, back to the tab) runs. */
  const loadError = useLoadError(terms);
  const heading = () => titleRef.current;
  /**
   * Set from the first tap until the request settles: `publish.isPending` (and the loading button)
   * only arrive with the next render, too late for a fast second tap.
   */
  const sending = useRef(false);
  const publishRef = useRef<HTMLButtonElement>(null);
  /**
   * Set when a publication worked with focus in the confirm: the confirm gives focus back to
   * Publish as it closes, and Publish is off now (nothing left to publish). The effect below then
   * moves it to the heading (round 3 rule; Publish is aria-disabled, so it can hold focus).
   */
  const toHeading = useRef(false);
  useEffect(() => {
    if (!toHeading.current || confirming) return;
    toHeading.current = false;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused === publishRef.current) {
      titleRef.current?.focus();
    }
  });
  /** The "Not published" message: brought into view and focused when a publish fails. */
  const problem = useRef<HTMLDivElement>(null);
  const failed = Boolean(publish.error) && !confirming;
  const typed = kept.draft;
  const setKept = kept.setDraft;

  // The confirm closes on a failure and the message renders at the top of the page, off screen
  // on a phone scrolled down to the button: show it and move focus to it (SA-IPH-03).
  useEffect(() => {
    if (!failed) return;
    problem.current?.scrollIntoView?.({ block: 'center' });
    problem.current?.focus({ preventScroll: true });
  }, [failed]);

  // Someone else published exactly this text: it changes nothing now, so it moves onto their
  // version and a later one can't bring it back as a change. A draft set back to where it started
  // goes once another version is showing (the editor already shows that version: goesOn).
  useEffect(() => {
    const now = terms.data;
    if (!typed || !now) return;
    if (sameRules(rulesOf(typed.text, now.locked_rules), now.rules)) {
      if (typed.base !== now.version) setKept({ ...typed, base: now.version, from: now.rules });
    } else if (touchedOn !== now.version && !changesSomething(typed, now)) {
      setKept(null);
    }
  }, [typed, terms.data, touchedOn, setKept]);

  // The error below stays while a refetch runs (Try again, the network coming back, back to the
  // tab) instead of the skeleton: with no data yet, TanStack puts the query back to pending, which
  // took the focused Try again away (review of #354, rounds 3 and 4).
  if (terms.isPending && !loadError && !tryAgain.retrying) {
    return (
      <div aria-busy="true">
        <PageHeader title="Rules & regulations" />
        <Skeleton className="h-64 rounded-au" />
      </div>
    );
  }
  // Only when there is nothing to show: a background refetch that fails (offline) keeps the rules
  // and any edits on screen (review of #354, 24 Dec 2026).
  if (!terms.data) {
    return (
      <div>
        {/* The same heading as the editor's: it keeps focus when Try again works. */}
        <PageHeader title="Rules & regulations" titleRef={titleRef} />
        {/* Gone when it loads, by Try again or by itself: focus goes to the heading. */}
        <KeepFocus target={heading}>
          <Banner
            tone="danger"
            title={
              tryAgain.failedAgain
                ? "Still couldn't load the rules & regulations"
                : "We couldn't load the rules & regulations"
            }
            text={
              tryAgain.retrying || terms.isFetching
                ? 'Trying again…'
                : getErrorMessage(loadError ?? terms.error)
            }
            action={
              <Button
                size="sm"
                variant="secondary"
                loading={tryAgain.retrying || terms.isFetching}
                onClick={(event) => void tryAgain.retry(event)}
              >
                Try again
              </Button>
            }
          />
        </KeepFocus>
        {/* A kept draft waits in this tab's storage: closing the tab would lose it. */}
        <UnsavedChangesGuard
          when={typed !== null}
          holdLinks={false}
          what="the rules & regulations"
        />
      </div>
    );
  }

  const current = terms.data;
  const readsAsCurrent = (d: RulesDraft) =>
    sameRules(rulesOf(d.text, current.locked_rules), current.rules);
  /**
   * The draft goes on, on its own version: it changes something, or it was set back to where it
   * started while this version is still the one showing (touchedOn).
   */
  const goesOn = (d: RulesDraft) =>
    changesSomething(d, current) || (touchedOn === current.version && !readsAsCurrent(d));
  const own = typed !== null && changesSomething(typed, current);
  /** The rules as typed, while they change something; else null. */
  const draft = own ? typed.text : null;
  const going = typed !== null && goesOn(typed);
  // A draft that reads as the published rules stays as typed (a blank line just typed before the
  // next rule), and so does one set back to where it started while it is being typed; one that
  // only repeats an older version gives way to the published rules.
  const text =
    typed !== null && (going || readsAsCurrent(typed)) ? typed.text : textFromRules(current.rules);
  const lines = rulesFromText(text);
  const rules = withoutLocked(lines, current.locked_rules);
  const rulesError = rulesProblem(lines) ?? rulesProblem(rules);
  const unchanged = sameRules(rules, current.rules);
  const basedOn = typed !== null && going ? typed.base : current.version;
  const stale409 = isApiError(publish.error, 'TERMS_VERSION_CHANGED');
  /** Someone else published since this draft was started: refused by the API, or seen on a refetch. */
  const stale = stale409 || basedOn !== current.version;
  const publishOff = rulesError !== null || unchanged || stale;

  function edit(text: string | null) {
    // Not while a publication is on its way (a reset drops its toast and leaves `sending` set), and
    // never a 409: it stays until Reload, so Publish cannot go out again on the old version (review
    // of #354, 23 Dec 2026). Any other refusal is cleared by the next edit.
    if (!sending.current && !publish.isPending && !stale409) publish.reset();
    // No draft before this edit (the one that came back was changed back): this one is new.
    if (text === null || draft === null) setShowRestored(false);
    if (text === null) {
      kept.clear();
      return;
    }
    setTouchedOn(current.version);
    // A draft that changes nothing (and is not being typed back) has no version of its own: the
    // next one starts on the published rules.
    kept.setDraft((before) =>
      before && goesOn(before)
        ? { ...before, text }
        : { text, base: current.version, from: current.rules },
    );
  }

  async function reload() {
    setReloading(true);
    const fresh = await terms.refetch();
    setReloading(false);
    // Offline or refused: the old rules are still all there is, so the message stays.
    if (!fresh.isSuccess) {
      tryAgain.failed(fresh.errorUpdatedAt);
      return;
    }
    publish.reset();
    // The draft stays, now based on the version just loaded. One changed back to what it was
    // started on goes, so the editor shows the new rules (review of #354, 24 Dec 2026).
    const loaded = fresh.data;
    kept.setDraft((before) =>
      before && changesSomething(before, loaded)
        ? { ...before, base: loaded.version, from: loaded.rules }
        : null,
    );
    // The button goes with the message: keep focus on the page, not <body> (WCAG 2.4.3).
    keepFocusOnPage(problem.current, titleRef.current);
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
          // The dialog gives focus back to Publish, which is off now (nothing left to publish):
          // keep it on the page, not <body> (WCAG 2.4.3; review of #354, 24 Dec 2026).
          const focused = document.activeElement;
          if (!focused || focused === document.body || focused.closest('[role="alertdialog"]')) {
            titleRef.current?.focus();
            toHeading.current = true;
          }
          setConfirming(false);
          kept.clear();
          setShowRestored(false);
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
      {/* Gone when a refresh works, by Try again or by itself: focus goes to the heading. */}
      {couldntRefresh(terms) ? (
        <KeepFocus target={heading}>
          <div
            role="status"
            className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.9375rem] text-amber"
          >
            {/* Each try changes the words, so a screen reader reads every outcome. */}
            <span>
              {tryAgain.retrying || reloading
                ? 'Trying again…'
                : `${tryAgain.failedAgain ? "Still couldn't" : "Couldn't"} refresh — showing the rules as last loaded.`}
            </span>
            <Button
              size="sm"
              variant="secondary"
              loading={tryAgain.retrying}
              onClick={(event) => void tryAgain.retry(event)}
            >
              Try again
            </Button>
          </div>
        </KeepFocus>
      ) : null}
      {/* These go away by their own button, or when a refetch makes them unnecessary: focus in
          them then goes to the heading, never <body> (review of #354, round 4). */}
      {showRestored && draft !== null && (
        <KeepFocus target={heading}>
          <div ref={restoredRef}>
            <Banner
              tone="info"
              className="mb-5"
              title="Your unsaved changes are back"
              text="We kept the changes you hadn't published when you were signed out or left the page. Check them, then publish or discard."
              onDismiss={() => {
                keepFocusOnPage(restoredRef.current, titleRef.current);
                setShowRestored(false);
              }}
            />
          </div>
        </KeepFocus>
      )}
      {stale || failed ? (
        <KeepFocus target={heading}>
          <div
            ref={problem}
            tabIndex={-1}
            role={stale ? 'alert' : undefined}
            className="mb-5 rounded-au outline-none"
          >
            {stale ? (
              <Banner
                tone="warn"
                title="Not published"
                text="Someone else published new rules since you opened this page. Reload to see them; your changes stay in the editor."
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={reloading}
                    onClick={() => void reload()}
                  >
                    Reload the rules
                  </Button>
                }
              />
            ) : (
              <Banner tone="danger" title="Not published" text={getErrorMessage(publish.error)} />
            )}
          </div>
        </KeepFocus>
      ) : null}

      {/* minmax(0,1fr): a long word or link in a rule wraps instead of widening the column and
          scrolling the page sideways by thousands of pixels (raters, 22 Dec 2026). */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
        <section aria-labelledby="rules-edit-title" className="min-w-0">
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
            error={draft !== null ? (rulesError ?? undefined) : undefined}
            onChange={(event) => edit(event.target.value)}
          />
          <div className="mt-4 flex flex-wrap gap-3">
            {/* aria-disabled, not disabled: a refetch can turn these off while they have focus
                (a colleague's version), and a disabled button drops focus to <body> (review of
                #354, round 4). Off, they read as unavailable and a tap does nothing. */}
            <Button
              ref={publishRef}
              aria-disabled={publishOff || undefined}
              onClick={() => {
                if (publishOff) return;
                publish.reset();
                setConfirming(true);
              }}
            >
              Publish new version
            </Button>
            <Button
              variant="secondary"
              aria-disabled={draft === null || undefined}
              onClick={() => {
                if (draft === null) return;
                edit(null);
                // Discarding turns this button off; put focus somewhere stable first.
                titleRef.current?.focus();
              }}
            >
              Discard changes
            </Button>
          </div>
        </section>

        <section aria-labelledby="rules-preview-title" className="min-w-0">
          <h2 id="rules-preview-title" className="mb-2 text-[1.0625rem] font-semibold text-ink">
            What students see
          </h2>
          {/* The student terms page's font, so the preview reads as students see it (SAD-29). */}
          <Card className="font-au-body">
            <p className="text-[0.9375rem] text-ink">
              To book and use the sports facilities on campus, you agree to the following:
            </p>
            {/* The student terms page's numbered clauses, so the preview matches what they read. */}
            <ol aria-label="Preview of the rules" className="mt-3 border-t border-line">
              {[...current.locked_rules, ...rules].map((rule, index) => (
                <li
                  key={`${index}-${rule}`}
                  className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 border-b border-line py-3 text-[0.9375rem] leading-[1.6] text-ink last:border-b-0"
                >
                  <span aria-hidden="true" className="font-medium text-au-red tabular-nums">
                    {index + 1}.
                  </span>
                  <span className="wrap-anywhere">{rule}</span>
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
        // The dialog waits for a publication on its way: closed, the text could be edited and the
        // edit then lost when the reply came (review of #354, 23 Dec 2026).
        onCancel={() => {
          if (!sending.current) setConfirming(false);
        }}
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
      <UnsavedChangesGuard
        when={draft !== null}
        what="the rules & regulations"
        onLeave={() => kept.clear()}
      />
    </div>
  );
}
