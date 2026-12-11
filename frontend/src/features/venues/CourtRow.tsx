import { LandPlot, Pencil, TriangleAlert } from 'lucide-react';
import { Segmented, Stepper, Tag, Toggle } from '@/components/ui';
import type { Venue } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { MAX_SPOTS } from './CourtSheet';

export interface CourtRowProps {
  venue: Venue;
  sportName: string;
  /** Capacity shown (the unsaved value when changed). */
  capacity: number;
  changed: boolean;
  onCapacity: (capacity: number) => void;
  onToggleOpen: (open: boolean) => void;
  onEdit: () => void;
  /** "Shared spots" number to return to after trying "Whole court". */
  sharedFallback: number;
}

/**
 * One court — a card on phones (AM11), a table row on desktop (AD07): Shared spots | Whole court,
 * players per time slot, the staff note, Edit and Open / Closed. One grid, re-placed per breakpoint.
 */
export function CourtRow({
  venue,
  sportName,
  capacity,
  changed,
  onCapacity,
  onToggleOpen,
  onEdit,
  sharedFallback,
}: CourtRowProps) {
  const label = `${sportName} ${venue.name}`;
  const shared = capacity > 1;

  return (
    <li
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-line bg-white p-4',
        'lg:grid-cols-[minmax(9rem,1fr)_18rem_minmax(15rem,1.2fr)_auto_auto] lg:gap-4 lg:rounded-none lg:border-0 lg:border-t lg:px-5 lg:py-3',
        !venue.is_active && 'bg-offwhite/60 lg:bg-offwhite/60',
      )}
    >
      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-2">
        <p className="text-lg font-semibold text-ink lg:text-base">{venue.name}</p>
        {venue.maintenance_note && (
          <Tag tone="amber" icon={TriangleAlert}>
            {venue.maintenance_note}
          </Tag>
        )}
        {changed && (
          <Tag tone="blue" size="sm">
            Not saved
          </Tag>
        )}
      </div>

      <Toggle
        checked={venue.is_active}
        onChange={onToggleOpen}
        label={`${label} open for bookings`}
        hideLabel
        stateLabels={{ on: 'Open', off: 'Closed' }}
        className="col-start-2 row-start-1 lg:col-start-5"
      />

      <Segmented
        label={`How ${label} is booked`}
        fullWidth
        className="col-span-2 row-start-2 lg:col-span-1 lg:col-start-2 lg:row-start-1"
        value={shared ? 'shared' : 'whole'}
        onChange={(v) => onCapacity(v === 'whole' ? 1 : Math.max(2, sharedFallback))}
        options={[
          { value: 'shared', label: 'Shared spots' },
          { value: 'whole', label: 'Whole court' },
        ]}
      />

      <div className="col-span-2 row-start-3 flex items-center justify-between gap-3 lg:col-span-1 lg:col-start-3 lg:row-start-1 lg:justify-start">
        {shared ? (
          <>
            <span className="text-slate lg:order-2 lg:text-[0.9375rem] lg:whitespace-nowrap">
              Players per time slot
            </span>
            <Stepper
              label={`Players per time slot on ${label}`}
              hideLabel
              value={capacity}
              min={2}
              max={MAX_SPOTS}
              onChange={onCapacity}
              className="lg:order-1"
            />
          </>
        ) : (
          <span className="flex min-h-12 items-center gap-2 text-slate">
            <LandPlot aria-hidden="true" size={20} strokeWidth={2} />1 booking takes the court
          </span>
        )}
      </div>

      <div className="col-span-2 row-start-4 lg:col-span-1 lg:col-start-4 lg:row-start-1">
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${label}`}
          className="-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-semibold text-au-red hover:bg-au-red-tint lg:ml-0"
        >
          <Pencil aria-hidden="true" size={16} strokeWidth={2} />
          Edit
        </button>
      </div>
    </li>
  );
}
