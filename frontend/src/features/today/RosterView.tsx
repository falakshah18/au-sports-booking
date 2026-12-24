import { Ban, CalendarX2, CirclePlus, Info, Radio, X } from 'lucide-react';
import { useState } from 'react';
import { Permission } from '@/auth/permissions';
import { useCan } from '@/auth/useSession';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { Avatar, Button, IconButton } from '@/components/ui';
import { IdPhoto, IdZoomSheet } from '@/features/verifications/IdPhoto';
import type { IdCardSide, RosterCourt, RosterPlayer, RosterSlot } from '@/lib/api/types';
import {
  booker,
  courtLabel,
  isPast,
  isRunning,
  OUTSIDE_HOURS_LABEL,
  playerName,
  slotTimeLine,
} from './boardModel';
import { CancelBookingSheet } from './CancelBookingSheet';
import { type RosterActions } from './useRosterActions';

export interface RosterViewProps {
  court: RosterCourt;
  slot: RosterSlot;
  nowMs: number;
  /** MANAGE_BOOKINGS: shows "Cancel this booking…". */
  canManage: boolean;
  actions: RosterActions;
}

/** The slot's time line with a live icon while the game is on ("4:00 – 5:00 PM · started 5 min ago"). */
export function RosterTimeLine({ slot, nowMs }: { slot: RosterSlot; nowMs: number }) {
  return (
    <span className="flex items-center gap-2 text-[0.9375rem] text-slate">
      {isRunning(slot, nowMs) && (
        <Radio aria-hidden="true" size={18} strokeWidth={2} className="shrink-0 text-au-red" />
      )}
      {slotTimeLine(slot, nowMs)}
    </span>
  );
}

/** Desktop side panel (AD02, AD11): header with close button + the booking. */
export function RosterPanel({ onClose, ...props }: RosterViewProps & { onClose: () => void }) {
  return (
    <section
      aria-labelledby="roster-panel-title"
      className="rounded-au border border-line bg-white p-5 shadow-sm"
    >
      <div className="flex items-start gap-2">
        <h2
          id="roster-panel-title"
          className="min-w-0 flex-1 pt-1.5 font-display text-[1.5rem] leading-tight font-normal text-ink"
        >
          {courtLabel(props.court)}
        </h2>
        <IconButton icon={X} label="Close" onClick={onClose} className="-mt-1 -mr-2" />
      </div>
      <div className="mt-1 mb-4">
        <RosterTimeLine slot={props.slot} nowMs={props.nowMs} />
      </div>
      <RosterView {...props} />
    </section>
  );
}

/**
 * One court at one time (AD02, AD11, AM03). One student books the whole court for their group,
 * so this shows who booked it (name and email), or that it is free or closed, and the quieter
 * "Cancel this booking…" for staff.
 */
export function RosterView({ court, slot, nowMs, canManage, actions }: RosterViewProps) {
  // The player the cancel sheet was opened for. Kept apart from the live slot so the sheet (and
  // its "already changed" error) stays open when a refresh shows the booking gone.
  const [cancelling, setCancelling] = useState<RosterPlayer | null>(null);
  return (
    <>
      <RosterBody
        slot={slot}
        nowMs={nowMs}
        canManage={canManage}
        onCancel={(player) => setCancelling(player)}
      />
      {cancelling && (
        <CancelBookingSheet
          court={court}
          slot={slot}
          player={cancelling}
          onCancel={actions.cancelBooking}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}

function RosterBody({
  slot,
  nowMs,
  canManage,
  onCancel,
}: {
  slot: RosterSlot;
  nowMs: number;
  canManage: boolean;
  onCancel: (player: RosterPlayer) => void;
}) {
  const ended = isPast(slot, nowMs);
  const who = booker(slot);

  if (slot.block_reason) {
    return (
      <p className="flex items-start gap-3 rounded-au border border-dashed border-blocked-line bg-blocked px-4 py-3 text-ink">
        <Ban aria-hidden="true" size={20} strokeWidth={2} className="mt-0.5 shrink-0 text-slate" />
        <span>
          <span className="font-semibold">Closed · {slot.block_reason}.</span> Students can&apos;t
          book this time.
        </span>
      </p>
    );
  }

  if (!who) {
    return (
      <p className="flex items-center gap-3 rounded-au border border-dashed border-line-strong px-4 py-3 text-[0.9375rem] text-charcoal">
        <CirclePlus
          aria-hidden="true"
          size={20}
          strokeWidth={2}
          className="shrink-0 text-charcoal"
        />
        {ended ? 'Nobody booked this court.' : 'Available — students can still book this court.'}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {slot.outside_hours && (
        <p className="flex items-start gap-3 rounded-au border border-line bg-paper px-4 py-3 text-ink">
          <Info
            aria-hidden="true"
            size={20}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-slate"
          />
          <span>
            <span className="font-semibold">{OUTSIDE_HOURS_LABEL}.</span> The hours changed after
            this was booked; the booking still stands.
          </span>
        </p>
      )}
      <p className="text-sm font-semibold text-slate">Booked by</p>
      <div className="flex items-center gap-3 rounded-au border border-line bg-white px-3 py-2.5">
        <Avatar name={playerName(who)} tone="gold" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold break-words text-ink">{playerName(who)}</span>
          <span className="block truncate text-sm text-slate">{who.email}</span>
          {who.player_count != null && (
            <span className="mt-0.5 block text-sm font-medium text-charcoal">
              Group size: {who.player_count}{' '}
              {who.player_count === 1 ? 'person (1 + 0)' : `people (1 + ${who.player_count - 1})`}
            </span>
          )}
        </span>
        {who.booked_by_staff && <StaffBookingTag className="shrink-0" />}
      </div>

      <BookerIdCard player={who} />

      {canManage && !ended && (
        <div className="flex justify-center pt-1">
          <Button variant="ghost" leadingIcon={CalendarX2} onClick={() => onCancel(who)}>
            Cancel this booking…
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The booker's ID card, front and back side by side (portrait, as on the upload step), so staff
 * at the court can check that the student in front of them is the one who booked. Only for staff
 * who may see ID photos; a student without photos (a staff booking) shows nothing.
 */
function BookerIdCard({ player }: { player: RosterPlayer }) {
  const canSeeIds = useCan(Permission.REVIEW_IDS);
  const [zoomSide, setZoomSide] = useState<IdCardSide | null>(null);
  if (!canSeeIds || player.booked_by_staff) return null;
  const name = playerName(player);
  return (
    <div>
      <p className="mb-2 text-sm font-semibold text-slate">ID card</p>
      <div className="grid grid-cols-2 gap-3">
        {(['front', 'back'] as const).map((side) => (
          <IdPhoto
            key={side}
            userId={player.user_id}
            name={name}
            side={side}
            zoomHint="Zoom"
            onZoom={() => setZoomSide(side)}
          />
        ))}
      </div>
      {zoomSide && (
        <IdZoomSheet
          userId={player.user_id}
          name={name}
          detail={player.email}
          initialSide={zoomSide}
          onClose={() => setZoomSide(null)}
        />
      )}
    </div>
  );
}
