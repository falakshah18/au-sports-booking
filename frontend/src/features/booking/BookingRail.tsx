import { useState } from 'react';
import { SportMark } from '@/components/brand/SportMark';
import { Skeleton, SLOT_KEY, SLOT_STYLES } from '@/components/ui';
import type { Booking, PublicSettings } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { CancelSpotSheet } from '@/features/my-bookings/CancelSpotSheet';
import { cancelInfo, formatSlotRange } from './bookingUtils';
import { InviteFriendsButton } from './InviteFriendsButton';

export interface BookingRailProps {
  /** The student's CONFIRMED bookings for the day on screen. */
  bookings: Booking[];
  loading: boolean;
  settings: PublicSettings;
  serverNow: number | undefined;
  /** The day on screen in a sentence: "today" or "on Wed, 23 Dec" (whenPhrase). */
  when?: string;
  /** A student who can't book yet: no "pick a free time" prompt. */
  readOnly?: boolean;
  className?: string;
}

/**
 * Desktop right rail (SD01): your bookings today and the colour key. The rules live on the
 * Profile page, so they aren't repeated here.
 */
export function BookingRail({
  bookings,
  loading,
  settings,
  serverNow,
  when = 'today',
  readOnly = false,
  className,
}: BookingRailProps) {
  return (
    <aside
      aria-label="Your day and the colour key"
      className={cn('flex flex-col gap-6', className)}
    >
      <TodayBookings
        bookings={bookings}
        loading={loading}
        settings={settings}
        serverNow={serverNow}
        when={when}
        readOnly={readOnly}
      />
      <SlotLegend />
    </aside>
  );
}

function TodayBookings({
  bookings,
  loading,
  settings,
  serverNow,
  when = 'today',
  readOnly = false,
}: BookingRailProps) {
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  return (
    <section aria-labelledby="rail-today" className="rounded-au border border-line bg-white p-4">
      {/* The list is the day on screen, which may be tomorrow (raters, 22 Dec 2026). */}
      <h2 id="rail-today" className="mb-1 text-[0.9375rem] font-semibold text-ink">
        Your bookings {when}
      </h2>
      {loading ? (
        <Skeleton lines={2} />
      ) : bookings.length === 0 ? (
        <p className="text-[0.9375rem] text-slate">
          {readOnly
            ? 'Nothing booked.'
            : 'Nothing booked yet. Pick an available time on the board to book a court.'}
        </p>
      ) : (
        <ul className="flex flex-col">
          {bookings.map((booking) => {
            const info = serverNow === undefined ? null : cancelInfo(booking, settings, serverNow);
            const ended = serverNow !== undefined && serverNow >= Date.parse(booking.end_time);
            const canInvite = !ended;
            return (
              <li key={booking.id} className="border-b border-line py-3 last:border-b-0 last:pb-0">
                <div className="flex items-center gap-3">
                  <SportMark sportName={booking.sport_name} size={36} />
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">
                      {formatSlotRange(booking.start_time, booking.end_time)} ·{' '}
                      <span className="whitespace-nowrap">{booking.venue_name}</span>
                    </p>
                    <p className="text-sm text-slate">{booking.sport_name} · Whole court</p>
                  </div>
                </div>
                {(canInvite || info?.canCancel) && (
                  // The same two text actions as a My bookings row (AU Native SPEC §4.8).
                  <div className="mt-1 flex flex-wrap gap-x-[22px] pl-12">
                    {canInvite && (
                      <InviteFriendsButton
                        booking={booking}
                        variant="ghost"
                        size="sm"
                        className="min-h-11! gap-1.5! px-0! py-0! text-[0.9375rem]! hover:bg-transparent! hover:underline active:bg-transparent!"
                      />
                    )}
                    {info?.canCancel && (
                      <button
                        type="button"
                        onClick={() => setCancelling(booking)}
                        className="inline-flex min-h-11 items-center rounded-au text-[0.9375rem] font-semibold text-ink hover:underline"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CancelSpotSheet booking={cancelling} onClose={() => setCancelling(null)} />
    </section>
  );
}

/**
 * Colour key for the board: a plain list, one colour swatch per state (same colours as the times),
 * with the meaning in words.
 */
export function SlotLegend({ className }: { className?: string }) {
  return (
    <section aria-labelledby="rail-key" className={cn('px-0', className)}>
      <h2 id="rail-key" className="mb-3 text-[0.9375rem] font-semibold text-ink">
        What the times mean
      </h2>
      <ul className="flex flex-col gap-2 text-[0.875rem] text-slate">
        {SLOT_KEY.map((item) => (
          <li key={item.display} className="flex items-center gap-3">
            <span
              aria-hidden="true"
              data-swatch={item.display}
              className={cn(
                'inline-flex h-8 min-w-[4.25rem] shrink-0 items-center justify-center rounded-au border px-2 text-[0.75rem]',
                // The board's past cells are faint but aria-disabled; the key's word must be legible.
                item.display === 'past'
                  ? SLOT_STYLES.past.replace('text-dim-day', 'text-dim')
                  : SLOT_STYLES[item.display],
                (item.display === 'open' || item.display === 'mine') && 'font-semibold',
              )}
            >
              {item.label === 'Limit reached' ? 'Limit' : item.label}
            </span>
            {/* The mini cell is hidden from screen readers: say its word here. */}
            <span className="sr-only">{item.label}: </span>
            <span>{item.meaning.charAt(0).toUpperCase() + item.meaning.slice(1)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
