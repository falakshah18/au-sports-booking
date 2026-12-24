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
import type { AdminPrivacy } from '@/lib/api/types';
import { formatShortDate } from '@/lib/time';
import { useLoadError } from '@/lib/useLoadError';
import { useSessionDraft } from '@/lib/useSessionDraft';
import { KeepFocus } from '@/features/settings/KeepFocus';
import { keepFocusOnPage, useRetry } from '@/features/settings/useRetry';
import { DEFAULT_NOTICE } from './defaultNotice';
import { NoticeBody } from './NoticeBody';
import { useAdminPrivacy, usePublishPrivacy } from './queries';

/** Same limit as the API (`PRIVACY_BODY_MAX_LENGTH`, backend/app/schemas/privacy.py). */
const MAX_LENGTH = 20_000;

/**
 * The text as the API stores it: Unix line endings, lines trimmed, no blank lines at the ends.
 * A tab inside a line (text pasted from a document) becomes a space, as the preview shows it: the
 * API refuses control characters inside a line.
 */
function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\t/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Privacy notice (Super admin only, `manage_setup`; 21 Dec 2026): the text of the public notice at
 * `/privacy`, edited as plain text with a live preview. Publishing makes a new version that shows
 * at once and, like the terms, asks everyone to agree again on `/terms` before their next booking
 * (22 Dec 2026, ADR-019 as amended). Before the first publication the
 * editor starts from the built-in notice. A publication names the version the draft was started
 * on: when someone else published since, the API refuses it (`409 PRIVACY_VERSION_CHANGED`) and
 * the page keeps the draft and offers to reload.
 */
/** The unsaved draft, kept for the tab so a session that ends mid-edit does not lose it. */
interface NoticeDraft {
  text: string;
  /** The version the draft was started on (a refetch while editing must not move it). */
  base: string;
  /** That version's text as the API stores it: a draft that reads the same changes nothing. */
  from: string;
}

/** What everyone reads now: the published version, else the built-in notice. */
function shownText(notice: AdminPrivacy): string {
  return notice.body ?? DEFAULT_NOTICE;
}

/** A kept draft as this page writes it (sessionStorage can hold anything). */
function isNoticeDraft(value: unknown): value is NoticeDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { text, base, from } = value as Partial<Record<keyof NoticeDraft, unknown>>;
  return typeof text === 'string' && typeof base === 'string' && typeof from === 'string';
}

/**
 * The draft changes something: the API would store it differently from the version it was
 * started on and from the notice showing now (when known). Only such a draft is kept, restored,
 * asked about on leaving and marked out of date. One that reads the same (extra spaces, blank
 * lines) used to be kept and came back over a colleague's newer notice, and Reload then Publish
 * made the old text the latest version (review of #354, 24 Dec 2026).
 */
function changesSomething(draft: NoticeDraft, current: AdminPrivacy | undefined): boolean {
  if (!isNoticeDraft(draft)) return false;
  const cleaned = normalise(draft.text);
  return cleaned !== draft.from && !(current && cleaned === normalise(shownText(current)));
}

export default function PrivacyEditorPage() {
  const toast = useToast();
  const notice = useAdminPrivacy();
  const publish = usePublishPrivacy();
  const { me } = useSession();
  const kept = useSessionDraft<NoticeDraft>(me ? `privacy:${me.id}` : null, (value) =>
    changesSomething(value, notice.data),
  );
  const typed = kept.draft;
  const setKept = kept.setDraft;
  const [showRestored, setShowRestored] = useState(kept.restored);
  const [reloading, setReloading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * The version showing when the notice was last edited: while it is still the one showing, a
   * draft set back to where it started stays as typed. It gives way only on Reload, when another
   * version arrives, or on coming back to the page, never in the middle of typing (review of #354,
   * round 5: a trailing space already swapped the editor to a colleague's notice).
   */
  const [touchedOn, setTouchedOn] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const tryAgain = useRetry(notice, titleRef);
  /** The load error, also while a refetch (Try again, reconnect, back to the tab) runs. */
  const loadError = useLoadError(notice);
  const heading = () => titleRef.current;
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
  const problemRef = useRef<HTMLDivElement>(null);
  const failed = Boolean(publish.error) && !confirming;

  // A failed publish renders its message at the top of the page: show it and focus it (SA-IPH-03).
  useEffect(() => {
    if (!failed) return;
    problemRef.current?.scrollIntoView?.({ block: 'center' });
    problemRef.current?.focus({ preventScroll: true });
  }, [failed]);

  // Someone else published exactly this text: it changes nothing now, so it moves onto their
  // version and a later one can't bring it back as a change. A draft set back to where it started
  // goes once another version is showing (the editor already shows that version: goesOn).
  useEffect(() => {
    const now = notice.data;
    if (!typed || !now) return;
    const nowText = normalise(shownText(now));
    if (normalise(typed.text) === nowText) {
      if (typed.base !== now.version) setKept({ ...typed, base: now.version, from: nowText });
    } else if (touchedOn !== now.version && !changesSomething(typed, now)) {
      setKept(null);
    }
  }, [typed, notice.data, touchedOn, setKept]);

  // The error below stays while a refetch runs (Try again, the network coming back, back to the
  // tab) instead of the skeleton: with no data yet, TanStack puts the query back to pending, which
  // took the focused Try again away (review of #354, rounds 3 and 4).
  if (notice.isPending && !loadError && !tryAgain.retrying) {
    return (
      <div aria-busy="true">
        <PageHeader title="Privacy notice" />
        <Skeleton className="h-64 rounded-au" />
      </div>
    );
  }
  // Only when there is nothing to show: a background refetch that fails (offline) keeps the notice
  // and any edits on screen (review of #354, 24 Dec 2026).
  if (!notice.data) {
    return (
      <div>
        {/* The same heading as the editor's: it keeps focus when Try again works. */}
        <PageHeader title="Privacy notice" titleRef={titleRef} />
        {/* Gone when it loads, by Try again or by itself: focus goes to the heading. */}
        <KeepFocus target={heading}>
          <Banner
            tone="danger"
            title={
              tryAgain.failedAgain
                ? "Still couldn't load the privacy notice"
                : "We couldn't load the privacy notice"
            }
            text={
              tryAgain.retrying || notice.isFetching
                ? 'Trying again…'
                : getErrorMessage(loadError ?? notice.error)
            }
            action={
              <Button
                size="sm"
                variant="secondary"
                loading={tryAgain.retrying || notice.isFetching}
                onClick={(event) => void tryAgain.retry(event)}
              >
                Try again
              </Button>
            }
          />
        </KeepFocus>
        {/* A kept draft waits in this tab's storage: closing the tab would lose it. */}
        <UnsavedChangesGuard when={typed !== null} holdLinks={false} what="the privacy notice" />
      </div>
    );
  }

  const current = notice.data;
  const currentText = shownText(current);
  const readsAsCurrent = (d: NoticeDraft) => normalise(d.text) === normalise(currentText);
  /**
   * The draft goes on, on its own version: it changes something, or it was set back to where it
   * started while this version is still the one showing (touchedOn).
   */
  const goesOn = (d: NoticeDraft) =>
    changesSomething(d, current) || (touchedOn === current.version && !readsAsCurrent(d));
  const own = typed !== null && changesSomething(typed, current);
  /** The text as typed, while it changes something; else null. */
  const draft = own ? typed.text : null;
  const going = typed !== null && goesOn(typed);
  // A draft that reads as the notice showing stays as typed (spaces just typed before the next
  // word), and so does one set back to where it started while it is being typed; one that only
  // repeats an older version gives way to the current notice.
  const text = typed !== null && (going || readsAsCurrent(typed)) ? typed.text : currentText;
  const cleaned = normalise(text);
  const problem = !cleaned
    ? 'Write the privacy notice before you publish it.'
    : cleaned.length > MAX_LENGTH
      ? `Keep the privacy notice to ${MAX_LENGTH.toLocaleString('en-IN')} characters or fewer.`
      : null;
  /** The text is what everyone reads now: the published version, else the built-in notice. */
  const sameAsCurrent = cleaned === normalise(currentText);
  // The text everyone reads now can't be published untouched: a new version asks everyone to agree
  // again to what they already read. That holds for a published version (raters, 22 Dec 2026)
  // and for the built-in notice before the first publication (reviewer, 24 Dec 2026), which
  // becomes the first version only after an edit.
  const unchanged = sameAsCurrent;
  const basedOn = typed !== null && going ? typed.base : current.version;
  const stale409 = isApiError(publish.error, 'PRIVACY_VERSION_CHANGED');
  const stale = stale409 || basedOn !== current.version;
  const publishOff = problem !== null || unchanged || stale;
  /** The built-in notice is showing, untouched: say why Publish is off (not once out of date). */
  const firstHint = current.body === null && sameAsCurrent && !stale;

  function edit(next: string | null) {
    // Not while a publication is on its way (a reset drops its toast and leaves `sending` set), and
    // never a 409: it stays until Reload, so Publish cannot go out again on the old version (review
    // of #354, 23 Dec 2026). Any other refusal is cleared by the next edit.
    if (!sending.current && !publish.isPending && !stale409) publish.reset();
    // No draft before this edit (the one that came back was changed back): this one is new.
    if (next === null || draft === null) setShowRestored(false);
    if (next === null) {
      kept.clear();
      return;
    }
    setTouchedOn(current.version);
    // A draft that changes nothing (and is not being typed back) has no version of its own: the
    // next one starts on the notice showing now.
    kept.setDraft((before) =>
      before && goesOn(before)
        ? { ...before, text: next }
        : { text: next, base: current.version, from: normalise(currentText) },
    );
  }

  async function reload() {
    setReloading(true);
    const fresh = await notice.refetch();
    setReloading(false);
    // Offline or refused: the old notice is still all there is, so the message stays.
    if (!fresh.isSuccess) {
      tryAgain.failed(fresh.errorUpdatedAt);
      return;
    }
    publish.reset();
    // The draft stays, now based on the version just loaded. One put back to what it was started
    // on goes, so the editor shows the new notice (review of #354, 24 Dec 2026).
    const loaded = fresh.data;
    kept.setDraft((before) =>
      before && changesSomething(before, loaded)
        ? { ...before, base: loaded.version, from: normalise(shownText(loaded)) }
        : null,
    );
    // The button goes with the message: keep focus on the page, not <body> (WCAG 2.4.3).
    keepFocusOnPage(problemRef.current, titleRef.current);
  }

  function submit() {
    if (sending.current) return;
    sending.current = true;
    publish.mutate(
      { body: cleaned, basedOn },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: ({ notice: published, created }) => {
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
          toast.show(
            created
              ? {
                  tone: 'success',
                  message: `Published version ${published.version}. It shows on the privacy notice now.`,
                }
              : { tone: 'neutral', message: 'The notice is unchanged, so nothing was published.' },
          );
        },
        onError: () => setConfirming(false),
      },
    );
  }

  return (
    <div>
      <PageHeader
        title="Privacy notice"
        titleRef={titleRef}
        subtitle="The public notice that explains what the app collects, who sees it and how long it is kept. Only Super admins can change it."
      />
      <p className="mb-4 text-slate">
        {current.published_at
          ? `Version ${current.version}, published ${formatShortDate(current.published_at)}${
              current.published_by_name ? ` by ${current.published_by_name}` : ''
            }.`
          : 'The built-in notice is showing. Publishing saves your text as the first version.'}
      </p>
      {/* Gone when a refresh works, by Try again or by itself: focus goes to the heading. */}
      {couldntRefresh(notice) ? (
        <KeepFocus target={heading}>
          <div
            role="status"
            className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.9375rem] text-amber"
          >
            {/* Each try changes the words, so a screen reader reads every outcome. */}
            <span>
              {tryAgain.retrying || reloading
                ? 'Trying again…'
                : `${tryAgain.failedAgain ? "Still couldn't" : "Couldn't"} refresh — showing the notice as last loaded.`}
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
            ref={problemRef}
            tabIndex={-1}
            role={stale ? 'alert' : undefined}
            className="mb-5 rounded-au outline-none"
          >
            {stale ? (
              <Banner
                tone="warn"
                title="Not published"
                text="Someone else published a new privacy notice since you opened this page. Reload to see it; your changes stay in the editor."
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={reloading}
                    onClick={() => void reload()}
                  >
                    Reload the notice
                  </Button>
                }
              />
            ) : (
              <Banner tone="danger" title="Not published" text={getErrorMessage(publish.error)} />
            )}
          </div>
        </KeepFocus>
      ) : null}

      {/* minmax(0,1fr): a long word or link wraps instead of widening the column (raters). */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
        <section aria-labelledby="privacy-edit-title" className="min-w-0">
          <h2 id="privacy-edit-title" className="mb-2 text-[1.0625rem] font-semibold text-ink">
            Edit
          </h2>
          <Textarea
            label="The notice"
            hint="Plain text. Start a heading with “## ” and a bullet with “- ”. Leave a blank line between paragraphs. Emails, phone numbers and https:// links become links."
            rows={24}
            value={text}
            error={draft !== null ? (problem ?? undefined) : undefined}
            onChange={(event) => edit(event.target.value)}
          />
          <div className="mt-4 flex flex-wrap gap-3">
            {/* aria-disabled, not disabled: a refetch can turn these off while they have focus
                (a colleague's version), and a disabled button drops focus to <body> (review of
                #354, round 4). Off, they read as unavailable and a tap does nothing. */}
            <Button
              ref={publishRef}
              aria-disabled={publishOff || undefined}
              aria-describedby={firstHint ? 'privacy-first-hint' : undefined}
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
          {firstHint ? (
            <p id="privacy-first-hint" className="mt-2 text-[0.9375rem] text-slate">
              Edit the notice to publish it as the first version.
            </p>
          ) : null}
        </section>

        <section aria-labelledby="privacy-preview-title" className="min-w-0">
          <h2 id="privacy-preview-title" className="mb-2 text-[1.0625rem] font-semibold text-ink">
            What everyone sees
          </h2>
          <Card className="min-w-0 font-au-body">
            {cleaned ? (
              <NoticeBody body={cleaned} />
            ) : (
              <p className="text-slate">Nothing to show yet.</p>
            )}
          </Card>
        </section>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Publish the new privacy notice?"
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
              It replaces the notice everyone sees at once, and asks every student and booking staff
              member to agree to it again before their next booking. Every version is kept in the
              Activity log, and you can publish another version later.
            </p>
            {publish.error ? <Banner tone="danger" text={getErrorMessage(publish.error)} /> : null}
          </>
        }
      />
      <UnsavedChangesGuard
        when={draft !== null}
        what="the privacy notice"
        onLeave={() => kept.clear()}
      />
    </div>
  );
}
