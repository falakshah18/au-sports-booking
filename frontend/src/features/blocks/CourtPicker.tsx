import { Check, CircleAlert } from 'lucide-react';
import { Chip } from '@/components/ui';
import type { Sport } from '@/lib/api/types';
import { cn } from '@/lib/cn';

export interface CourtPickerProps {
  /** Active sports with their active courts. */
  sports: Sport[];
  value: number[];
  onChange: (venueIds: number[]) => void;
  legend: string;
  hideLegend?: boolean;
  error?: string;
  className?: string;
}

/** Court chips per sport plus an "All <sport>" chip (question 1: "Which courts?"). */
export function CourtPicker({
  sports,
  value,
  onChange,
  legend,
  hideLegend,
  error,
  className,
}: CourtPickerProps) {
  const selected = new Set(value);
  const withCourts = sports.filter((s) => s.venues.length > 0);

  function toggle(id: number) {
    onChange(selected.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  }

  function toggleAll(sport: Sport) {
    const ids = sport.venues.map((v) => v.id);
    const all = ids.every((id) => selected.has(id));
    onChange(all ? value.filter((v) => !ids.includes(v)) : [...new Set([...value, ...ids])]);
  }

  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={cn('mb-2 font-semibold text-ink', hideLegend && 'sr-only')}>
        {legend}
      </legend>
      {error && (
        <p className="mb-2 flex items-center gap-1.5 text-[0.9375rem] font-semibold text-danger">
          <CircleAlert aria-hidden="true" size={16} strokeWidth={2} />
          {error}
        </p>
      )}
      <div className="flex flex-col gap-4">
        {withCourts.map((sport) => {
          const all = sport.venues.every((v) => selected.has(v.id));
          return (
            <div key={sport.id}>
              {withCourts.length > 1 && (
                <p className="mb-1.5 text-sm font-bold tracking-wide text-slate uppercase">
                  {sport.name}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {sport.venues.map((venue) => {
                  const on = selected.has(venue.id);
                  return (
                    <Chip
                      key={venue.id}
                      selected={on}
                      icon={on ? Check : undefined}
                      onClick={() => toggle(venue.id)}
                      aria-label={`${sport.name} ${venue.name}`}
                    >
                      {venue.name}
                    </Chip>
                  );
                })}
                {sport.venues.length > 1 && (
                  <Chip
                    selected={all}
                    icon={all ? Check : undefined}
                    onClick={() => toggleAll(sport)}
                  >
                    All {sport.name.toLowerCase()}
                  </Chip>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
