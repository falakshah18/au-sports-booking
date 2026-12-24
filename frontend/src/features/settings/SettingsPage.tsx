import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CalendarCheck, CircleCheck, IdCard, Undo2, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession } from '@/auth/useSession';
import { UnsavedChangesGuard } from '@/components/UnsavedChangesGuard';
import { Banner, Button, Card, PageHeader, Skeleton, useToast } from '@/components/ui';
import { focusMainContent } from '@/components/ui/useFocusTrap';
import { isApiError } from '@/lib/api/client';
import { updateAdminSettings } from '@/lib/api/endpoints';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import { couldntRefresh, useSettings } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Settings, SettingsChangedDetails, SettingsPatch } from '@/lib/api/types';
import { formatLongDate, formatTime, hhmmToMinutes } from '@/lib/time';
import { useLoadError } from '@/lib/useLoadError';
import { useSessionDraft } from '@/lib/useSessionDraft';
import { useSingleFlight } from '@/lib/useSingleFlight';
import {
  parseValidityMonths,
  VALIDITY_MAX,
  VALIDITY_MIN,
  VALIDITY_RANGE_ERROR,
} from './validityMonths';
import { PillNumber, PillSelect, PillTime, RuleSentence, type PillOption } from './RuleParts';
import { changedSettings, editsLeftAfterSave } from './settingsPatch';
import { KeepFocus } from './KeepFocus';
import { StickySaveBar } from './StickySaveBar';
import { keepFocusOnPage, useRetry } from './useRetry';

type Key = keyof SettingsPatch;

/** Keys that belong to one sentence count as one changed rule. */
const RULE_OF: Partial<Record<Key, string>> = {
  closing_time: 'opening_time',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Options for a number setting; keeps an unusual current value selectable. */
function numberOptions(
  values: readonly number[],
  current: number | null,
  label: (n: number) => string,
  /** Label of the extra empty option (`null`, e.g. "any number of"); none when left out. */
  emptyLabel?: string,
): PillOption[] {
  const list = [...values];
  if (current !== null && !list.includes(current)) list.push(current);
  list.sort((a, b) => a - b);
  return [
    ...(emptyLabel !== undefined ? [{ value: '', label: emptyLabel }] : []),
    ...list.map((n) => ({ value: String(n), label: label(n) })),
  ];
}

const toNumber = (value: string) => (value === '' ? null : Number(value));

/** "8:00" (12-hour, no AM/PM) for slot examples. */
function clock(minutes: number) {
  const h = Math.floor(minutes / 60) % 12 || 12;
  return `${h}:${String(minutes % 60).padStart(2, '0')}`;
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  const id = `rules-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <Card as="section" padding="lg" aria-labelledby={id} className="min-w-0">
      <h2 id={id} className="mb-2 flex items-center gap-2 text-[1.0625rem] font-semibold text-ink">
        <Icon aria-hidden="true" size={18} strokeWidth={1.75} className="text-charcoal" />
        {title}
      </h2>
      {children}
    </Card>
  );
}

/**
 * AD08 — Booking rules (Super admin). Every rule is a sentence with its value in a pill; the
 * sticky save bar appears only when something changed.
 */
/** Under the opening-hours sentence (schedule changes are recorded with when they take effect). */
export const HOURS_HELP =
  'New hours count from the moment you save. Usage numbers on History keep the hours that applied on each day.';

/** Under "Approved access renews every" (ADR-012: the same period for everyone). */
export const RENEWAL_HELP =
  'Then everyone renews their ID check: they send new ID photos and staff check they are still at Ahmedabad University. Staff can pick a different end date for one student when approving.';

/**
 * The unsaved state of the page, kept in sessionStorage (useSessionDraft) so it survives the
 * session ending mid-edit. `base` is the `updated_at` the edits were started on: it is sent as
 * `based_on_updated_at`, and a newer `updated_at` (someone else saved) stops the save.
 */
interface SettingsDraft {
  edits: SettingsPatch;
  /** The renewal box as typed (null: show the value); kept apart so "" or "61" can be shown. */
  validityText: string | null;
  base: string | null;
  /**
   * Each edited rule's value when it was first changed: a rule set back to it is no edit, even
   * after someone else has saved another value, and gives way to theirs (review of #354, 24 Dec
   * 2026). On Reload and after a save it becomes the value just loaded or saved. Missing in a draft
   * kept before then.
   */
  from?: SettingsPatch;
}

const EMPTY_DRAFT: SettingsDraft = { edits: {}, validityText: null, base: null };

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A kept draft as this page writes it (sessionStorage can hold anything). */
function isSettingsDraft(value: unknown): value is SettingsDraft {
  if (!isObject(value)) return false;
  const { edits, validityText, base, from } = value as Partial<
    Record<keyof SettingsDraft, unknown>
  >;
  return (
    isObject(edits) &&
    (validityText === undefined || validityText === null || typeof validityText === 'string') &&
    (base === null || typeof base === 'string') &&
    (from === undefined || isObject(from))
  );
}

/** `settings`' values of `keys` (the starting values of those rules). */
function valuesOf(settings: Settings | SettingsPatch, keys: string[]): SettingsPatch {
  const all = settings as Record<string, unknown>;
  return Object.fromEntries(keys.map((key) => [key, all[key]]));
}

/**
 * Rules typed into a box, a character at a time: on the way to "60" the renewal box reads "6",
 * and a time box passes through other times. Set back to where they started they give way only
 * when the edit is over: on leaving the box, on Reload, or when the server's rules change (review
 * of #354, round 4: the box jumped to a colleague's value in the middle of typing).
 */
const TYPED: readonly string[] = ['opening_time', 'closing_time', 'verification_validity_months'];

/**
 * The draft without the rules that already hold the edited value on `server`, or `null` when none
 * is left. A rule changed and changed back used to stay in the kept draft: after someone else
 * saved it came back as a change, and Save put the old value back over theirs (review of #354,
 * 24 Dec 2026). Rules in `typing` are still being typed: they stay even when they read as where
 * they started.
 */
function settled(
  draft: SettingsDraft,
  server: Settings,
  typing: readonly string[] = [],
): SettingsDraft | null {
  const from: Record<string, unknown> = draft.from ?? {};
  // Also a rule set back to the value it was first changed from (editors-r2-1): once someone else
  // has saved another value it would otherwise stay as an edit and Save would put the old one back.
  const edits = Object.fromEntries(
    Object.entries(changedSettings(server, draft.edits)).filter(
      ([key, value]) =>
        typing.includes(key) ||
        !(key in from) ||
        JSON.stringify(value) !== JSON.stringify(from[key]),
    ),
  ) as SettingsPatch;
  const keys = Object.keys(edits);
  if (keys.length === 0) return null;
  return {
    ...draft,
    edits,
    from: valuesOf(
      from,
      keys.filter((key) => key in from),
    ),
    validityText: 'verification_validity_months' in edits ? draft.validityText : null,
  };
}

const ORDER_ERROR = 'Opening time must be before closing time.';

/** "Enter an opening time.": each time box is checked on its own (raters, 22 Dec 2026). */
function hoursProblem(opening: string, closing: string): string | undefined {
  if (!opening && !closing) return 'Enter an opening and a closing time.';
  if (!opening) return 'Enter an opening time.';
  if (!closing) return 'Enter a closing time.';
  if (opening >= closing) return ORDER_ERROR;
  return undefined;
}

/**
 * The draft once a save of `sent` came back as `saved`: rules changed while the save was on its
 * way stay, based on the saved version; the rest is saved. `null` when nothing is left (review of
 * #354, 23 Dec 2026: the whole draft used to be cleared, losing those edits).
 */
function draftAfterSave(
  draft: SettingsDraft | null,
  sent: SettingsPatch,
  saved: Settings,
): SettingsDraft | null {
  if (!draft) return null;
  const edits = editsLeftAfterSave(draft.edits, sent, saved);
  if (Object.keys(edits).length === 0) return null;
  return {
    edits,
    validityText: 'verification_validity_months' in edits ? draft.validityText : null,
    base: saved.updated_at,
    from: valuesOf(saved, Object.keys(edits)),
  };
}

/** Who saved first: from a 409's details, else from the refetched rules. */
function changedBy(error: unknown, server: Settings): { name: string | null; at: string | null } {
  if (isApiError(error, 'SETTINGS_CHANGED')) {
    const details = error.details as Partial<SettingsChangedDetails> | undefined;
    return { name: details?.updated_by_name ?? null, at: details?.updated_at ?? null };
  }
  return { name: server.updated_by_name, at: server.updated_at };
}

export default function SettingsPage() {
  const settings = useSettings();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { me } = useSession();
  // Rules that hold the server's value are dropped from the draft (settled), so a draft with no
  // edits left is all there is to leave out.
  const kept = useSessionDraft<SettingsDraft>(
    me ? `settings:${me.id}` : null,
    (value) => isSettingsDraft(value) && Object.keys(value.edits).length > 0,
  );
  const draft = kept.draft ?? EMPTY_DRAFT;
  const { edits } = draft;
  /** The renewal box as typed, while it is an edit. */
  const validityText = 'verification_validity_months' in edits ? draft.validityText : null;
  const keptDraft = kept.draft;
  const setKept = kept.setDraft;
  const [showRestored, setShowRestored] = useState(kept.restored);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [reloading, setReloading] = useState(false);
  const staleBanner = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const warningsRef = useRef<HTMLDivElement>(null);
  const tryAgain = useRetry(settings, titleRef);
  /** The load error, also while a refetch (Try again, reconnect, back to the tab) runs. */
  const loadError = useLoadError(settings);
  const heading = () => titleRef.current;
  /** Set from the tap on Save until the request settles: `save.isPending` arrives a task later. */
  const sending = useRef(false);

  const save = useMutation({
    mutationFn: ({ patch, basedOn }: { patch: SettingsPatch; basedOn: string }) =>
      updateAdminSettings(patch, basedOn),
    onSuccess: async (result, { patch }) => {
      const saved = result.settings;
      queryClient.setQueryData<Settings>(queryKeys.admin.settings, saved);
      // Only what was sent is saved: a rule changed while the save was on its way stays as a new
      // unsaved change (review of #354, 23 Dec 2026).
      kept.setDraft((current) => draftAfterSave(current, patch, saved));
      setShowRestored(false);
      setWarnings(result.warnings);
      toast.show({
        tone: 'success',
        icon: CircleCheck,
        message: 'Booking rules saved. They apply straight away.',
      });
      // The save bar that held the focused button is gone: put focus somewhere useful, never
      // <body> (WCAG 2.4.3; raters, 22 Dec 2026). Focus in a rule changed while saving stays there.
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused.closest('[data-save-bar]')) {
        focusMainContent();
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.slots.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
      ]);
    },
  });

  const flight = useSingleFlight(save.isPending);
  const stale409 = isApiError(save.error, 'SETTINGS_CHANGED');

  // A 409 appears at the top of a long page while the person is at the save bar: bring it into
  // view and move focus to it, so it is seen and read (the rules editor's lesson, SA-IPH-03).
  useEffect(() => {
    if (!stale409) return;
    staleBanner.current?.scrollIntoView?.({ block: 'center' });
    staleBanner.current?.focus({ preventScroll: true });
  }, [stale409]);

  // Someone else saved the value edited here (or a kept draft came back with one): that rule is
  // no longer an edit, so their next change can't bring it back as one. Not while a save is on its
  // way: what is left of the draft is worked out when it comes back (draftAfterSave).
  // A rule being typed gives way only when the server's rules change (or a kept draft comes
  // back), not on each keystroke (TYPED).
  const saving = save.isPending;
  const seen = useRef<Settings | undefined>(undefined);
  useEffect(() => {
    const now = settings.data;
    if (!now || saving) return;
    const serverChanged = seen.current !== now;
    seen.current = now;
    if (!keptDraft) return;
    const left = settled(keptDraft, now, serverChanged ? [] : TYPED);
    if (left && Object.keys(left.edits).length === Object.keys(keptDraft.edits).length) return;
    setKept(left);
  }, [keptDraft, settings.data, saving, setKept]);

  // The error below stays while a refetch runs (Try again, the network coming back, back to the
  // tab) instead of the skeleton: with no data yet, TanStack puts the query back to pending, which
  // took the focused Try again away (review of #354, rounds 3 and 4).
  if (settings.isPending && !loadError && !tryAgain.retrying) {
    return (
      <div>
        <PageHeader title="Booking rules" />
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-64 rounded-au" />
          <Skeleton className="h-40 rounded-au" />
        </div>
      </div>
    );
  }
  // Only when there is nothing to show: a background refetch that fails (offline) keeps the rules,
  // the edits and the save bar on screen (review of #354, 24 Dec 2026).
  if (!settings.data) {
    return (
      <div>
        {/* The same heading as the page's: it keeps focus when Try again works. */}
        <PageHeader title="Booking rules" titleRef={titleRef} />
        {/* Gone when the rules load, by Try again or by themselves: focus goes to the heading. */}
        <KeepFocus target={heading}>
          <Banner
            tone="danger"
            title={
              tryAgain.failedAgain
                ? "Still couldn't load the booking rules"
                : "We couldn't load the booking rules"
            }
            text={
              tryAgain.retrying || settings.isFetching
                ? 'Trying again…'
                : getErrorMessage(loadError ?? settings.error)
            }
            action={
              <Button
                size="sm"
                variant="secondary"
                loading={tryAgain.retrying || settings.isFetching}
                onClick={(event) => void tryAgain.retry(event)}
              >
                Try again
              </Button>
            }
          />
        </KeepFocus>
        {/* A kept draft waits in this tab's storage: closing the tab would lose it. */}
        <UnsavedChangesGuard when={keptDraft !== null} holdLinks={false} what="the booking rules" />
      </div>
    );
  }

  const server = settings.data;
  const value: Settings = { ...server, ...edits };
  const changedKeys = Object.keys(changedSettings(server, edits)) as Key[];
  const changedRules = new Set(changedKeys.map((key) => RULE_OF[key] ?? key)).size;
  const isChanged = (...keys: Key[]) => keys.some((k) => changedKeys.includes(k));
  /** The version the edits started on; a newer one on the server means someone saved since. */
  const basedOn = draft.base ?? server.updated_at;
  const stale = changedRules > 0 && (stale409 || basedOn !== server.updated_at);
  const who = changedBy(save.error, server);

  /**
   * Clears a refused save's message for the next edit. Not while a save is on its way (a reset
   * drops its clean-up and frees Save for a second PATCH), and never a 409: it stays until Reload,
   * so Save cannot go out again on the old version (review of #354, 23 Dec 2026).
   */
  function clearRefusal() {
    if (!sending.current && !save.isPending && !stale409) save.reset();
  }

  function update(patch: Partial<SettingsDraft>) {
    clearRefusal();
    // Nothing changed before this edit (what came back was changed back): this draft is new.
    if (changedRules === 0) setShowRestored(false);
    // While a save is on its way the server's value is about to change: a rule set back to it is
    // still a change from what is being saved (draftAfterSave works out what is left).
    const onItsWay = sending.current || save.isPending;
    kept.setDraft((current) => {
      const before = current ?? EMPTY_DRAFT;
      const next = { ...before, ...patch };
      // A draft with nothing left to save has no version of its own: it starts again on what the
      // server has now.
      const live = onItsWay || (before.base !== null && settled(before, server, TYPED) !== null);
      // Each rule changed for the first time starts from the value showing now.
      const from: Record<string, unknown> = live ? { ...before.from } : {};
      for (const key of Object.keys(next.edits)) if (!(key in from)) from[key] = server[key as Key];
      if (onItsWay) return { ...next, from, base: before.base ?? server.updated_at };
      // A rule set back to its saved value, or to where it started, is dropped (settled); one
      // being typed only when the box is left (TYPED).
      return settled(
        { ...next, from, base: live ? before.base : server.updated_at },
        server,
        TYPED,
      );
    });
  }

  function set<K extends Key>(key: K, next: Settings[K]) {
    update({ edits: { ...edits, [key]: next } });
  }

  /**
   * Leaving a box ends that edit: a typed rule that reads as where it started gives way (to a
   * colleague's newer value, if there is one). Not while a save is on its way (draftAfterSave).
   */
  function settleTyped() {
    if (sending.current || save.isPending) return;
    kept.setDraft((current) => {
      if (!current) return current;
      const left = settled(current, server);
      return left && Object.keys(left.edits).length === Object.keys(current.edits).length
        ? current
        : left;
    });
  }

  function discard() {
    clearRefusal();
    kept.clear();
    setShowRestored(false);
    // The Discard button unmounts with the save bar: keep focus on the page, not <body> (#351).
    titleRef.current?.focus();
  }

  async function reload() {
    setReloading(true);
    const fresh = await settings.refetch();
    setReloading(false);
    // Offline or refused: the old rules are still all there is, so the message stays.
    if (!fresh.isSuccess) {
      tryAgain.failed(fresh.errorUpdatedAt);
      return;
    }
    // A save still on its way is left to report for itself.
    if (!sending.current) save.reset();
    // The edits stay, now based on what was just loaded; rules the other person changed that were
    // not edited here (or were changed back) show their new values.
    const loaded = fresh.data;
    kept.setDraft((current) => {
      const left = current && settled(current, loaded);
      return (
        left && {
          ...left,
          base: loaded.updated_at,
          from: valuesOf(loaded, Object.keys(left.edits)),
        }
      );
    });
    // The button goes with the message: keep focus on the page, not <body> (WCAG 2.4.3).
    keepFocusOnPage(staleBanner.current, titleRef.current);
  }

  const hoursError = hoursProblem(value.opening_time, value.closing_time);
  const orderError = hoursError === ORDER_ERROR;

  const validityError =
    validityText !== null && parseValidityMonths(validityText) === null
      ? VALIDITY_RANGE_ERROR
      : undefined;

  function setValidity(text: string) {
    const months = parseValidityMonths(text);
    // Not a valid number: keep the save bar up (Save is refused below) without a value to send.
    update({
      validityText: text,
      edits: { ...edits, verification_validity_months: months ?? Number.NaN },
    });
  }

  function onSave() {
    // The save bar disables Save while a value is invalid or stale; this is the guard behind it.
    if (hoursError || validityError || stale) return;
    // One PATCH per tap, decided now: isPending only arrives a task later (raters, 22 Dec 2026).
    flight.run((done) => {
      sending.current = true;
      save.mutate(
        { patch: changedSettings(server, edits), basedOn },
        {
          onSettled: () => {
            sending.current = false;
            done();
          },
        },
      );
    });
  }

  const open = hhmmToMinutes(value.opening_time);
  const close = hhmmToMinutes(value.closing_time);
  const slot = value.slot_duration_mins;
  const slotExample =
    close - open >= slot * 2
      ? `Courts will show times like ${clock(open)}–${clock(open + slot)}, ${clock(open + slot)}–${clock(open + 2 * slot)} … ` +
        ((close - open) % slot >= value.walk_in_cutoff_mins && (close - open) % slot > 0
          ? 'A shorter last slot is added because time is left over.'
          : 'A shorter last slot is added if time is left over.')
      : undefined;
  const lateExample = `Example: a ${clock(14 * 60)}–${clock(14 * 60 + slot)} PM game can still be booked until ${clock(14 * 60 + slot - value.walk_in_cutoff_mins)} PM.`;

  return (
    <div className="min-w-0">
      <PageHeader
        title="Booking rules"
        titleRef={titleRef}
        subtitle="Read each rule as a sentence. Change the value in a box to change the rule."
      />
      {server.updated_at && (
        <p className="-mt-3 mb-5 text-[0.9375rem] text-slate">
          Last changed {server.updated_by_name ? `by ${server.updated_by_name} ` : ''}on{' '}
          {formatLongDate(server.updated_at)}.
        </p>
      )}
      {/* Gone when a refresh works, by Try again or by itself: focus goes to the heading. */}
      {couldntRefresh(settings) ? (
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
      {showRestored && changedRules > 0 && (
        <KeepFocus target={heading}>
          <div ref={restoredRef}>
            <Banner
              tone="info"
              className="mb-5"
              title="Your unsaved changes are back"
              text="We kept the changes you hadn't saved when you were signed out or left the page. Check them, then save or discard."
              onDismiss={() => {
                keepFocusOnPage(restoredRef.current, titleRef.current);
                setShowRestored(false);
              }}
            />
          </div>
        </KeepFocus>
      )}
      {stale ? (
        <KeepFocus target={heading}>
          <div
            ref={staleBanner}
            tabIndex={-1}
            role="alert"
            className="mb-5 rounded-au outline-none"
          >
            <Banner
              tone="warn"
              title="Not saved"
              text={
                <>
                  {messageForCode('SETTINGS_CHANGED')}
                  {who.name || who.at ? (
                    <>
                      {' '}
                      Saved{who.name ? ` by ${who.name}` : ''}
                      {who.at ? ` on ${formatLongDate(who.at)} at ${formatTime(who.at)}` : ''}.
                    </>
                  ) : null}
                </>
              }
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
          </div>
        </KeepFocus>
      ) : null}
      {warnings.length > 0 && (
        <KeepFocus target={heading}>
          <div ref={warningsRef}>
            <Banner
              tone="warn"
              className="mb-5"
              title="Saved — please note"
              text={warnings.join(' ')}
              onDismiss={() => {
                keepFocusOnPage(warningsRef.current, titleRef.current);
                setWarnings([]);
              }}
            />
          </div>
        </KeepFocus>
      )}
      {save.error && !stale409 ? (
        <Banner
          tone="danger"
          className="mb-5"
          title="Not saved"
          text={
            isApiError(save.error, 'INVALID_SETTINGS') && save.error.message
              ? save.error.message
              : getErrorMessage(save.error)
          }
        />
      ) : null}

      <div className="flex min-w-0 flex-col gap-5">
        <Section icon={CalendarCheck} title="Booking">
          {/* api-design.md: each schedule change is audit-logged with before/after hours and
              `effective_at`, so historical usage numbers use the hours in force at the time. */}
          <RuleSentence error={hoursError} help={HOURS_HELP}>
            <span>Courts are open from</span>
            <PillTime
              label="Courts are open from"
              value={value.opening_time}
              onChange={(v) => set('opening_time', v)}
              onBlur={settleTyped}
              invalid={orderError || !value.opening_time}
              changed={isChanged('opening_time')}
            />
            {/* "to" stays with the closing time when the sentence wraps (SA-AND-23). */}
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <span>to</span>
              <PillTime
                label="Courts close at"
                value={value.closing_time}
                onChange={(v) => set('closing_time', v)}
                onBlur={settleTyped}
                invalid={orderError || !value.closing_time}
                changed={isChanged('closing_time')}
              />
            </span>
          </RuleSentence>

          <RuleSentence help={slotExample}>
            <span>Each booking lasts</span>
            <PillSelect
              label="Each booking lasts"
              value={String(value.slot_duration_mins)}
              options={numberOptions(
                [30, 45, 60, 90, 120],
                value.slot_duration_mins,
                (n) => `${n} minutes`,
              )}
              onChange={(v) => set('slot_duration_mins', Number(v))}
              changed={isChanged('slot_duration_mins')}
            />
          </RuleSentence>

          <RuleSentence>
            <span>Students can book</span>
            <PillSelect
              label="How far ahead students can book"
              value={String(value.advance_booking_days)}
              options={numberOptions([0, 1, 2, 3, 7], value.advance_booking_days, (n) =>
                n === 0 ? 'on the same day only' : `up to ${plural(n, 'day')} ahead`,
              )}
              onChange={(v) => set('advance_booking_days', Number(v))}
              changed={isChanged('advance_booking_days')}
            />
          </RuleSentence>

          <RuleSentence>
            <span>Each student can book up to</span>
            <PillSelect
              label="Bookings per student per day"
              value={String(value.default_daily_quota)}
              options={numberOptions([1, 2, 3, 4, 5, 6], value.default_daily_quota, (n) =>
                plural(n, 'time'),
              )}
              onChange={(v) => set('default_daily_quota', Number(v))}
              changed={isChanged('default_daily_quota')}
            />
            <span>a day</span>
            <PillSelect
              label="The daily limit counts"
              value={value.quota_scope}
              options={[
                { value: 'per_sport', label: 'for each sport' },
                { value: 'per_court', label: 'on each court' },
              ]}
              onChange={(v) => set('quota_scope', v as Settings['quota_scope'])}
              changed={isChanged('quota_scope')}
            />
          </RuleSentence>

          <RuleSentence help="Counts different courts or tables in a day, across all sports.">
            <span>Each student can play on</span>
            <PillSelect
              label="Different courts per student per day"
              value={value.max_courts_per_day === null ? '' : String(value.max_courts_per_day)}
              options={numberOptions(
                [1, 2, 3, 4],
                value.max_courts_per_day,
                (n) => `up to ${n}`,
                'any number of',
              )}
              onChange={(v) => set('max_courts_per_day', toNumber(v))}
              changed={isChanged('max_courts_per_day')}
            />
            <span>different courts a day</span>
          </RuleSentence>

          <RuleSentence help={lateExample}>
            <span>Students can join a game that has started if at least</span>
            <PillSelect
              label="Late booking: minutes that must be left"
              value={String(value.walk_in_cutoff_mins)}
              options={numberOptions([0, 5, 10, 15, 20, 30], value.walk_in_cutoff_mins, (n) =>
                plural(n, 'minute'),
              )}
              onChange={(v) => set('walk_in_cutoff_mins', Number(v))}
              changed={isChanged('walk_in_cutoff_mins')}
            />
            <span>are left</span>
          </RuleSentence>
        </Section>

        <Section icon={Undo2} title="Cancelling">
          <RuleSentence>
            <span>Students</span>
            <PillSelect
              label="Students can cancel their own bookings"
              value={value.enable_self_cancellation ? 'yes' : 'no'}
              options={[
                { value: 'yes', label: 'can' },
                { value: 'no', label: "can't" },
              ]}
              onChange={(v) => set('enable_self_cancellation', v === 'yes')}
              changed={isChanged('enable_self_cancellation')}
            />
            <span>cancel their own bookings</span>
          </RuleSentence>

          {value.enable_self_cancellation && (
            <RuleSentence help="They can always undo a new booking within 3 minutes of making it.">
              <span>Students can cancel for free until</span>
              <PillSelect
                label="Free cancelling ends this long before the start"
                value={String(value.self_cancel_cutoff_mins)}
                options={numberOptions(
                  [0, 15, 30, 45, 60, 120, 180],
                  value.self_cancel_cutoff_mins,
                  (n) =>
                    n === 0
                      ? 'the moment'
                      : n >= 60 && n % 60 === 0
                        ? plural(n / 60, 'hour')
                        : `${n} minutes`,
                )}
                onChange={(v) => set('self_cancel_cutoff_mins', Number(v))}
                changed={isChanged('self_cancel_cutoff_mins')}
              />
              <span>before the start</span>
            </RuleSentence>
          )}
        </Section>

        <Section icon={IdCard} title="ID approval">
          <RuleSentence help={RENEWAL_HELP} error={validityError}>
            <span>Approved access renews every</span>
            <PillNumber
              label="Approved access renews every"
              value={validityText ?? String(server.verification_validity_months ?? '')}
              min={VALIDITY_MIN}
              max={VALIDITY_MAX}
              onChange={setValidity}
              onBlur={settleTyped}
              invalid={validityError !== undefined}
              changed={isChanged('verification_validity_months')}
            />
            <span>
              {parseValidityMonths(validityText ?? String(server.verification_validity_months)) ===
              1
                ? 'month'
                : 'months'}
            </span>
          </RuleSentence>

          <RuleSentence>
            <span>Remind students</span>
            <PillSelect
              label="Reminder before access ends"
              value={String(value.expiry_reminder_days)}
              options={numberOptions([7, 14, 21, 30, 45, 60], value.expiry_reminder_days, (n) =>
                plural(n, 'day'),
              )}
              onChange={(v) => set('expiry_reminder_days', Number(v))}
              changed={isChanged('expiry_reminder_days')}
            />
            <span>before their access ends</span>
          </RuleSentence>
        </Section>

        <Section icon={Ban} title="Blocking courts">
          <RuleSentence help={`For example ${clock(16 * 60)}–${clock(16 * 60 + 90)} PM.`}>
            <span>Blocks start and end on</span>
            <PillSelect
              label="Block times step"
              value={String(value.block_granularity_mins)}
              options={numberOptions([5, 10, 15, 30, 60], value.block_granularity_mins, (n) =>
                n === 60 ? 'the hour' : `${n}-minute steps`,
              )}
              onChange={(v) => set('block_granularity_mins', Number(v))}
              changed={isChanged('block_granularity_mins')}
            />
          </RuleSentence>
          <RuleSentence help="Stops a typo from closing a court for years.">
            <span>A repeating block can last up to</span>
            <PillSelect
              label="Longest repeating block"
              value={String(value.max_block_series_days)}
              options={numberOptions(
                [28, 56, 91, 122, 183, 274, 366],
                value.max_block_series_days,
                (n) =>
                  n === 366
                    ? 'a year'
                    : n >= 90
                      ? `${Math.round(n / 30.4)} months`
                      : plural(Math.round(n / 7), 'week'),
              )}
              onChange={(v) => set('max_block_series_days', Number(v))}
              changed={isChanged('max_block_series_days')}
            />
          </RuleSentence>
        </Section>
      </div>

      <StickySaveBar
        count={changedRules}
        noun="rule"
        saving={save.isPending}
        blockedReason={
          hoursError || validityError
            ? 'Fix the highlighted rule before saving.'
            : stale
              ? 'Reload the rules before saving (see the message at the top).'
              : undefined
        }
        onDiscard={discard}
        onSave={onSave}
      />
      <UnsavedChangesGuard
        when={changedRules > 0}
        what="the booking rules"
        onLeave={() => kept.clear()}
      />
    </div>
  );
}
