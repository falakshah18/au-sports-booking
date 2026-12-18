import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, Skeleton, SLOT_KEY, SLOT_STYLES } from '@/components/ui';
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
    <aside aria-label="Your day and the colour key" className="flex flex-col gap-4">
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
    <Card as="section" aria-labelledby="rail-today" padding="sm" className="p-4">
      <h2 id="rail-today" className="mb-3 text-lg font-bold text-ink">
        Your bookings today
      </h2>
      {loading ? (
        <Skeleton lines={2} />
      ) : bookings.length === 0 ? (
        <p className="text-[0.9375rem] text-slate">
          Nothing booked yet. Pick a free time on the board to book a court.
        </p>
      ) : (
        <ul className="flex flex-col gap-4">
          {bookings.map((booking) => {
            const info = serverNow === undefined ? null : cancelInfo(booking, settings, serverNow);
            const ended = serverNow !== undefined && serverNow >= Date.parse(booking.end_time);
            const canInvite = !ended;
            return (
              <li key={booking.id}>
                <div className="flex items-center gap-3 rounded-lg bg-au-red-tint p-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-au-red text-white">
                    <Check aria-hidden="true" size={20} strokeWidth={2.5} />
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold text-ink">
                      {formatSlotRange(booking.start_time, booking.end_time)} · {booking.venue_name}
                    </p>
                    <p className="text-sm text-slate">{booking.sport_name} · Whole court</p>
                  </div>
                </div>
                {(canInvite || info?.canCancel) && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {canInvite && (
                      <InviteFriendsButton
                        size="sm"
                        booking={booking}
                        className={info?.canCancel ? undefined : 'col-span-2'}
                      />
                    )}
                    {info?.canCancel && (
                      <Button
                        size="sm"
                        variant="secondary"
                        leadingIcon={X}
                        onClick={() => setCancelling(booking)}
                        className={canInvite ? undefined : 'col-span-2'}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CancelSpotSheet booking={cancelling} onClose={() => setCancelling(null)} />
    </Card>
  );
}

/**
 * Colour key for the board: a plain list, one colour swatch per state (same colours as the times),
 * with the meaning in words.
 */
export function SlotLegend({ className }: { className?: string }) {
  return (
    <Card as="section" aria-labelledby="rail-key" padding="sm" className={cn('p-4', className)}>
      <h2 id="rail-key" className="mb-3 text-lg font-bold text-ink">
        Colour key
      </h2>
      <ul className="flex flex-col gap-2.5 text-[0.9375rem] text-charcoal">
        {SLOT_KEY.map((item) => (
          <li key={item.display} className="flex items-center gap-3">
            <span
              aria-hidden="true"
              data-swatch={item.display}
              className={cn('size-5 shrink-0 rounded-md border', SLOT_STYLES[item.display])}
            />
            <span>
              <span className="font-semibold text-ink">{item.label}</span> — {item.meaning}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
