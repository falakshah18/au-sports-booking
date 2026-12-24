import type { Ref } from 'react';
import type { IsoDate } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { stripDays } from './bookingUtils';

export interface DayStripProps {
  /** Today in IST (from the server's clock when known). */
  today: IsoDate;
  /** The day on screen. */
  selected: IsoDate;
  /** `advance_booking_days` from the settings: days after that are "Not open yet". */
  advanceDays: number;
  onSelect: (date: IsoDate) => void;
  ref?: Ref<HTMLDivElement>;
}

/**
 * Day strip: 7 equal columns, "Today" or the weekday over the date. The selected day is a solid
 * ink chip with white text. Days outside the booking window are dimmed, `aria-disabled` and named
 * "…, not open yet"; they stay reachable so a keyboard or screen reader user hears why.
 *
 * Raters, 22 Dec 2026: each day is named in one `aria-label` (Chrome put a space before the comma
 * when it joined the stacked lines), every day is at least 44px wide and the strip scrolls on a
 * 320px screen instead of squeezing "Today" out of its chip, and the selected day uses the system
 * highlight in Windows high contrast.
 *
 * Label in name (WCAG 2.5.3; axe `label-content-name-mismatch`, CI 23 Dec 2026): the name starts
 * with exactly the words on the button, "Fri 25" → "Fri 25 December, not open yet", so a speech
 * input user can say what they see. A space sits between the two lines: whitespace between flex
 * items is not drawn, but without it axe read the button as "Fri25", which is in no name.
 */
export function DayStrip({ today, selected, advanceDays, onSelect, ref }: DayStripProps) {
  const days = stripDays(today, advanceDays);
  return (
    // A scroll box clips on every side: 6px of room around the days for the focus ring (3px,
    // 2px out), taken back with negative margins so nothing moves (review of #354).
    <div className="-mx-5 mt-2.5 -mb-1.5 overflow-x-auto [scrollbar-width:none] px-5 py-1.5 md:-mx-1.5 md:px-1.5">
      <div
        ref={ref}
        role="group"
        aria-label="Day"
        className="grid grid-cols-[repeat(7,minmax(2.75rem,1fr))] gap-1 lg:max-w-xl"
      >
        {days.map((day) => {
          const on = day.date === selected;
          return (
            <button
              key={day.date}
              type="button"
              aria-label={`${day.label} ${day.dayOfMonth} ${day.month}${day.open ? '' : ', not open yet'}`}
              aria-pressed={day.open ? on : undefined}
              aria-disabled={day.open ? undefined : true}
              data-date={day.date}
              onClick={() => {
                if (day.open && !on) onSelect(day.date);
              }}
              className={cn(
                'flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border border-transparent py-1.5 transition-colors',
                'aria-disabled:cursor-not-allowed',
                on
                  ? 'bg-ink text-white forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none'
                  : day.open
                    ? 'hover:bg-white'
                    : // Not open yet: greyed out in high contrast too, not drawn like a button.
                      'forced-colors:border-[GrayText]',
              )}
            >
              <span
                className={cn(
                  'text-[0.75rem] leading-tight whitespace-nowrap',
                  on
                    ? 'text-white/80 forced-colors:text-[HighlightText]'
                    : day.open
                      ? 'text-slate'
                      : 'text-dim-day forced-colors:text-[GrayText]',
                )}
              >
                {day.label}
              </span>{' '}
              <span
                className={cn(
                  'text-[1.25rem] leading-[1.1] font-semibold tabular-nums',
                  on
                    ? 'text-white forced-colors:text-[HighlightText]'
                    : day.open
                      ? 'text-ink'
                      : 'text-dim-day forced-colors:text-[GrayText]',
                )}
              >
                {day.dayOfMonth}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
