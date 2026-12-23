import { CircleAlert } from 'lucide-react';
import { Chip, Input, Toggle } from '@/components/ui';
import type { Weekday } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import {
  lastAllowedDay,
  longShortDate,
  seriesLimitLabel,
  weekdayOf,
  WEEKDAYS,
  weekdaysPhrase,
  type BlockDraft,
  type BlockRules,
  type DraftErrors,
} from './blockModel';
import { WHEN_IDS } from './whenErrors';

export interface WhenFieldsProps {
  draft: BlockDraft;
  onChange: (patch: Partial<BlockDraft>) => void;
  rules: BlockRules;
  errors: DraftErrors;
  /** 'panel' = desktop side panel (AD04), 'wizard' = mobile step 2 (AM08). */
  variant: 'panel' | 'wizard';
}

/** Question 2 "When?": start / end time, first day, weekly repeat on weekdays until a date. */
export function WhenFields({ draft, onChange, rules, errors, variant }: WhenFieldsProps) {
  const step = rules.granularity * 60;
  const maxDay = lastAllowedDay(draft, rules);
  const limit = seriesLimitLabel(rules.maxSeriesDays);

  function setFirstDay(firstDay: string) {
    const patch: Partial<BlockDraft> = { firstDay };
    if (firstDay && !draft.repeat) patch.weekdays = [weekdayOf(firstDay)];
    onChange(patch);
  }

  function setRepeat(repeat: boolean) {
    onChange({
      repeat,
      weekdays:
        repeat && draft.weekdays.length === 0 && draft.firstDay
          ? [weekdayOf(draft.firstDay)]
          : draft.weekdays,
    });
  }

  function toggleDay(day: Weekday) {
    onChange({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((d) => d !== day)
        : [...draft.weekdays, day].sort(),
    });
  }

  const firstDay = (
    <Input
      id={WHEN_IDS.firstDay}
      label="First day"
      type="date"
      value={draft.firstDay}
      min={rules.today}
      onChange={(e) => setFirstDay(e.target.value)}
      error={errors.firstDay}
      required
    />
  );
  const starts = (
    <Input
      id={WHEN_IDS.start}
      label="Starts"
      type="time"
      value={draft.start}
      step={step}
      onChange={(e) => onChange({ start: e.target.value })}
      required
    />
  );
  const ends = (
    <Input
      id={WHEN_IDS.end}
      label="Ends"
      type="time"
      value={draft.end}
      step={step}
      onChange={(e) => onChange({ end: e.target.value })}
      required
    />
  );
  const timesError = errors.times && (
    <p className="flex items-center gap-1.5 text-[0.9375rem] font-semibold text-danger">
      <CircleAlert aria-hidden="true" size={16} strokeWidth={2} className="shrink-0" />
      {errors.times}
    </p>
  );

  const weekdayPicker = (
    <fieldset id={WHEN_IDS.weekdays} tabIndex={-1} className="min-w-0">
      <legend className="sr-only">Repeat on these days</legend>
      {variant === 'panel' ? (
        <div className="flex flex-wrap gap-2">
          {WEEKDAYS.map((day) => (
            <Chip
              key={day.value}
              selected={draft.weekdays.includes(day.value)}
              onClick={() => toggleDay(day.value)}
              aria-label={day.long}
            >
              {day.short}
            </Chip>
          ))}
        </div>
      ) : (
        <div className="flex justify-between gap-1.5">
          {WEEKDAYS.map((day) => {
            const on = draft.weekdays.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                aria-pressed={on}
                aria-label={day.long}
                onClick={() => toggleDay(day.value)}
                className={cn(
                  'flex size-11 shrink-0 items-center justify-center rounded-full border-2 text-base font-semibold transition-colors',
                  on
                    ? 'border-au-red bg-au-red text-white'
                    : 'border-control bg-white text-ink hover:border-au-red',
                )}
              >
                {day.letter}
              </button>
            );
          })}
        </div>
      )}
      {errors.weekdays ? (
        <p className="mt-2 text-[0.9375rem] font-semibold text-danger">{errors.weekdays}</p>
      ) : (
        variant === 'wizard' &&
        draft.weekdays.length > 0 && (
          <p className="mt-2 text-[0.9375rem] text-slate">
            {weekdaysPhrase(draft.weekdays).replace(/^./, (c) => c.toUpperCase())}
          </p>
        )
      )}
    </fieldset>
  );

  const until = (
    <Input
      id={WHEN_IDS.until}
      label="Until"
      type="date"
      value={draft.until}
      min={draft.firstDay || rules.today}
      max={maxDay || undefined}
      onChange={(e) => onChange({ until: e.target.value })}
      hint={variant === 'wizard' ? `Up to ${limit} ahead.` : undefined}
      error={errors.until}
      required
      wrapperClassName={variant === 'panel' ? 'max-w-56' : undefined}
    />
  );

  if (variant === 'wizard') {
    return (
      <div className="flex flex-col gap-5">
        {firstDay}
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {starts}
          {ends}
        </div>
        {timesError}
        <Toggle
          checked={draft.repeat}
          onChange={setRepeat}
          label="Repeat every week"
          className="justify-start"
        />
        {draft.repeat && (
          <>
            {weekdayPicker}
            {until}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid min-w-0 gap-3 sm:grid-cols-3">
        {starts}
        {ends}
        {firstDay}
      </div>
      {timesError}
      <Toggle checked={draft.repeat} onChange={setRepeat} label="Repeat every week on" />
      {draft.repeat && (
        <>
          {weekdayPicker}
          <div className="flex flex-wrap items-end gap-3">
            {until}
            <p className="pb-3 text-[0.9375rem] text-slate">
              {draft.until && !errors.until ? `${longShortDate(draft.until)} · ` : ''}max {limit}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
