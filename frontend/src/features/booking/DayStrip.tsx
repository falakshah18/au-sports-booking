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
 * Raters, 22 Dec 2026: each day is named in one `aria-label` ("Today 11 December"; the visible
 * weekday and date are its first words, so axe's label-content-name rule is satisfied), every day
 * is at least 44px wide and the strip scrolls on a 320px screen instead of squeezing "Today" out
 * of its chip, and the selected day uses the system highlight in Windows high contrast.
 */
export function DayStrip({ today, selected, advanceDays, onSelect, ref }: DayStripProps) {
  const days = stripDays(today, advanceDays);
  return (
    <div className="-mx-5 mt-4 overflow-x-auto [scrollbar-width:none] px-5 md:mx-0 md:px-0">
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
                {day.label}{' '}
              </span>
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
