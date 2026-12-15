import { Archive, LandPlot, Pencil, Users } from 'lucide-react';
import { Tag } from '@/components/ui';
import type { Venue } from '@/lib/api/types';
import { cn } from '@/lib/cn';

export interface CourtRowProps {
  venue: Venue;
  sportName: string;
  /** Opens the "Permanently retire court" warning popup (open courts only). */
  onRetire: () => void;
  onEdit: () => void;
}

/**
 * One court — a card on phones (AM11), a table row on desktop (AD07): how it is booked, Edit and
 * "Permanently retire court". One grid, re-placed per breakpoint.
 *
 * Retiring is for good (H23): a retired court is listed as Retired and the page offers no way to
 * reopen it. A court out of use for a while (a net repair) gets an all-day block instead, so
 * courts have no closed reason or note (F23).
 *
 * Every court is a whole court for now (decision #61, G30), so the Whole court / Shared spots
 * choice and the players-per-slot stepper are hidden (#152). A court that already has shared
 * spots (only sample data) shows its capacity read-only.
 */
export function CourtRow({ venue, sportName, onRetire, onEdit }: CourtRowProps) {
  const label = `${sportName} ${venue.name}`;
  const shared = venue.capacity > 1;
  const retired = !venue.is_active;

  return (
    <li
      aria-label={label}
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-line bg-white p-4',
        'lg:grid-cols-[minmax(9rem,1fr)_minmax(15rem,1.5fr)_auto_auto] lg:gap-4 lg:rounded-none lg:border-0 lg:border-t lg:px-5 lg:py-3',
        retired && 'bg-offwhite/60 lg:bg-offwhite/60',
      )}
    >
      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-2">
        <p
          className={cn(
            'min-w-0 text-lg font-semibold [overflow-wrap:anywhere] lg:text-base',
            retired ? 'text-slate' : 'text-ink',
          )}
        >
          {venue.name}
        </p>
        {retired && <Tag icon={Archive}>Retired</Tag>}
      </div>

      <p className="col-span-2 row-start-2 flex min-h-12 items-center gap-2 text-slate lg:col-span-1 lg:col-start-2 lg:row-start-1">
        {retired ? (
          "Retired. Students can't book it."
        ) : shared ? (
          <>
            <Users aria-hidden="true" size={20} strokeWidth={2} />
            Shared spots · {venue.capacity} players per time slot
          </>
        ) : (
          <>
            <LandPlot aria-hidden="true" size={20} strokeWidth={2} />
            Whole court · 1 booking takes the court
          </>
        )}
      </p>

      <div className="col-span-2 row-start-3 flex flex-wrap items-center gap-x-2 lg:col-span-2 lg:col-start-3 lg:row-start-1 lg:justify-end">
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${label}`}
          className="-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-semibold text-au-red hover:bg-au-red-tint lg:ml-0"
        >
          <Pencil aria-hidden="true" size={16} strokeWidth={2} />
          Edit
        </button>
        {!retired && (
          <button
            type="button"
            onClick={onRetire}
            aria-label={`Permanently retire court ${label}`}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-semibold text-danger hover:bg-danger-tint"
          >
            <Archive aria-hidden="true" size={16} strokeWidth={2} />
            Permanently retire court
          </button>
        )}
      </div>
    </li>
  );
}
