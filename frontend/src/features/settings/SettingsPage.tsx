import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CalendarCheck, CircleCheck, IdCard, Undo2, type LucideIcon } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Banner, Button, Card, PageHeader, Skeleton, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { updateAdminSettings } from '@/lib/api/endpoints';
import { getErrorMessage } from '@/lib/api/errors';
import { useSettings } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Settings, SettingsPatch } from '@/lib/api/types';
import { formatLongDate, hhmmToMinutes } from '@/lib/time';
import {
  parseValidityMonths,
  VALIDITY_MAX,
  VALIDITY_MIN,
  VALIDITY_RANGE_ERROR,
} from './validityMonths';
import { PillNumber, PillSelect, PillTime, RuleSentence, type PillOption } from './RuleParts';
import { changedSettings } from './settingsPatch';
import { StickySaveBar } from './StickySaveBar';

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

export default function SettingsPage() {
  const settings = useSettings();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [edits, setEdits] = useState<SettingsPatch>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  /** The renewal box as typed (null: show the value); kept apart so "" or "61" can be shown. */
  const [validityText, setValidityText] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const save = useMutation({
    mutationFn: (patch: SettingsPatch) => updateAdminSettings(patch),
    onSuccess: async (result) => {
      queryClient.setQueryData<Settings>(queryKeys.admin.settings, result.settings);
      setEdits({});
      setValidityText(null);
      setWarnings(result.warnings);
      toast.show({
        tone: 'success',
        icon: CircleCheck,
        message: 'Booking rules saved. They apply straight away.',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.slots.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.home }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.bookingsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.auditAll }),
      ]);
    },
  });

  if (settings.isPending) {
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
  if (settings.error || !settings.data) {
    return (
      <div>
        <PageHeader title="Booking rules" />
        <Banner
          tone="danger"
          title="We couldn't load the booking rules"
          text={getErrorMessage(settings.error)}
          action={
            <Button size="sm" variant="secondary" onClick={() => void settings.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  const server = settings.data;
  const value: Settings = { ...server, ...edits };
  const changedKeys = Object.keys(changedSettings(server, edits)) as Key[];
  const changedRules = new Set(changedKeys.map((key) => RULE_OF[key] ?? key)).size;
  const isChanged = (...keys: Key[]) => keys.some((k) => changedKeys.includes(k));

  function set<K extends Key>(key: K, next: Settings[K]) {
    save.reset();
    setEdits((current) => ({ ...current, [key]: next }));
  }

  const hoursError =
    value.opening_time && value.closing_time && value.opening_time >= value.closing_time
      ? 'Opening time must be before closing time.'
      : undefined;

  const validityError =
    validityText !== null && parseValidityMonths(validityText) === null
      ? VALIDITY_RANGE_ERROR
      : undefined;

  function setValidity(text: string) {
    setValidityText(text);
    const months = parseValidityMonths(text);
    if (months !== null) {
      set('verification_validity_months', months);
      return;
    }
    // Not a valid number: keep the save bar up (Save is refused below) without a value to send.
    save.reset();
    setEdits((current) => ({ ...current, verification_validity_months: Number.NaN }));
  }

  function onSave() {
    // The save bar disables Save while a value is invalid; this is the guard behind it.
    if (hoursError || validityError) return;
    save.mutate(changedSettings(server, edits));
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
        subtitle="Read each rule as a sentence. Click a highlighted value to change it."
      />
      {server.updated_at && (
        <p className="-mt-3 mb-5 text-[0.9375rem] text-slate">
          Last changed {server.updated_by_name ? `by ${server.updated_by_name} ` : ''}on{' '}
          {formatLongDate(server.updated_at)}.
        </p>
      )}

      {warnings.length > 0 && (
        <Banner
          tone="warn"
          className="mb-5"
          title="Saved — please note"
          text={warnings.join(' ')}
          onDismiss={() => setWarnings([])}
        />
      )}
      {save.error ? (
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
              invalid={Boolean(hoursError)}
              changed={isChanged('opening_time')}
            />
            <span>to</span>
            <PillTime
              label="Courts close at"
              value={value.closing_time}
              onChange={(v) => set('closing_time', v)}
              invalid={Boolean(hoursError)}
              changed={isChanged('closing_time')}
            />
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
          hoursError || validityError ? 'Fix the highlighted rule before saving.' : undefined
        }
        onDiscard={() => {
          save.reset();
          setEdits({});
          setValidityText(null);
          // The Discard button unmounts with the save bar: keep focus on the page, not <body>.
          titleRef.current?.focus();
        }}
        onSave={onSave}
      />
    </div>
  );
}
