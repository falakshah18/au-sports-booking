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
 * AU Native day strip (SPEC §4.3): 7 equal columns, "Today" then the weekday over the date in
 * Playfair. The selected day is AU Red with a 2px bar on the bottom rule. Days outside the booking
 * window are dimmed, `aria-disabled` and named "…, not open yet"; they stay reachable so a
 * keyboard or screen reader user hears why.
 */
export function DayStrip({ today, selected, advanceDays, onSelect, ref }: DayStripProps) {
  const days = stripDays(today, advanceDays);
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Day"
      className="mt-3.5 grid grid-cols-7 border-b border-line"
    >
      {days.map((day) => {
        const on = day.date === selected;
        return (
          <button
            key={day.date}
            type="button"
            aria-pressed={day.open ? on : undefined}
            aria-disabled={day.open ? undefined : true}
            data-date={day.date}
            onClick={() => {
              if (day.open && !on) onSelect(day.date);
            }}
            className={cn(
              'relative flex min-h-11 min-w-0 flex-col items-center gap-0.5 rounded-au pt-1 pb-2',
              'aria-disabled:cursor-not-allowed',
              on &&
                'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:bg-au-red after:content-[""]',
            )}
          >
            <span
              className={cn(
                'text-xs leading-tight',
                on ? 'font-semibold text-au-red' : day.open ? 'text-slate' : 'text-dim-day',
              )}
            >
              {day.label}
            </span>
            <span className="sr-only">,</span>{' '}
            <span
              className={cn(
                'font-display text-[1.3125rem] leading-[1.1] font-semibold',
                on ? 'text-au-red' : day.open ? 'text-ink' : 'text-dim-day',
              )}
            >
              {day.dayOfMonth}
            </span>{' '}
            <span className="sr-only">
              {day.month}
              {day.open ? '' : ', not open yet'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
