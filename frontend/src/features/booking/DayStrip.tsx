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
 */
export function DayStrip({ today, selected, advanceDays, onSelect, ref }: DayStripProps) {
  const days = stripDays(today, advanceDays);
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Day"
      className="mt-4 grid grid-cols-7 gap-1 lg:max-w-xl"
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
              'flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md py-1.5 transition-colors',
              'aria-disabled:cursor-not-allowed',
              on ? 'bg-ink text-white' : day.open && 'hover:bg-white',
            )}
          >
            <span
              className={cn(
                'text-[0.75rem] leading-tight',
                on ? 'text-white/80' : day.open ? 'text-slate' : 'text-dim-day',
              )}
            >
              {day.label}
            </span>
            <span className="sr-only">,</span>{' '}
            <span
              className={cn(
                'text-[1.25rem] leading-[1.1] font-semibold tabular-nums',
                on ? 'text-white' : day.open ? 'text-ink' : 'text-dim-day',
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
