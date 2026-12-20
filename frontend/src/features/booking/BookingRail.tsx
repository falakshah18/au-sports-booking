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
}

/**
 * Desktop right rail (SD01): your bookings today and the colour key. The rules live on the
 * Profile page, so they aren't repeated here.
 */
export function BookingRail({ bookings, loading, settings, serverNow }: BookingRailProps) {
  return (
    <aside aria-label="Your day and the colour key" className="flex flex-col gap-6">
      <TodayBookings
        bookings={bookings}
        loading={loading}
        settings={settings}
        serverNow={serverNow}
      />
      <SlotLegend />
    </aside>
  );
}

function TodayBookings({ bookings, loading, settings, serverNow }: BookingRailProps) {
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  return (
    <section aria-labelledby="rail-today" className="border-t border-ink pt-3">
      <h2 id="rail-today" className="eyebrow-au mb-2">
        Your bookings today
      </h2>
      {loading ? (
        <Skeleton lines={2} />
      ) : bookings.length === 0 ? (
        <p className="text-[0.9375rem] text-slate">
          Nothing booked yet. Pick a free time on the board to book a court.
        </p>
      ) : (
        <ul className="flex flex-col">
          {bookings.map((booking) => {
            const info = serverNow === undefined ? null : cancelInfo(booking, settings, serverNow);
            const ended = serverNow !== undefined && serverNow >= Date.parse(booking.end_time);
            const canInvite = !ended;
            return (
              <li key={booking.id} className="border-b border-line py-3">
                <div className="flex items-center gap-3">
                  <SportMark sportName={booking.sport_name} size={36} />
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">
                      {formatSlotRange(booking.start_time, booking.end_time)} · {booking.venue_name}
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
    <section aria-labelledby="rail-key" className={cn('border-t border-ink pt-3', className)}>
      <h2 id="rail-key" className="eyebrow-au mb-3">
        Colour key
      </h2>
      <ul className="flex flex-col gap-2.5 text-[0.9375rem] text-charcoal">
        {SLOT_KEY.map((item) => (
          <li key={item.display} className="flex items-center gap-3">
            <span
              aria-hidden="true"
              data-swatch={item.display}
              className={cn('size-5 shrink-0 rounded-au border', SLOT_STYLES[item.display])}
            />
            <span>
              <span className="font-semibold text-ink">{item.label}</span> — {item.meaning}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
