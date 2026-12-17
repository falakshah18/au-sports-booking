import { CalendarCheck, Check, Clock, LandPlot, MapPin, Timer, Undo2 } from 'lucide-react';
import { Banner, Button, Sheet } from '@/components/ui';
import { getErrorMessage } from '@/lib/api';
import type { CourtSlots, IsoDate, PublicSettings, Slot } from '@/lib/api/types';
import { confirmLines, formatWhen, type QuotaSummary } from './bookingUtils';
import { DetailList } from './DetailList';

export interface ConfirmBookingSheetProps {
  court: CourtSlots;
  slot: Slot;
  sportName: string;
  today: IsoDate | undefined;
  /** "today" or "on Sat, 12 Dec". */
  when: string;
  settings: PublicSettings;
  serverNow: number;
  quota: QuotaSummary | null;
  submitting: boolean;
  /** Errors that keep the sheet open (network, server…), shown inline so the student can retry. */
  error: unknown;
  /** The slot stopped being bookable while the sheet was open (e.g. someone else booked it). */
  unavailableText?: string;
  /** A 429 is cooling down: "Book the court" waits for Retry-After (default 5 s). */
  coolingDown?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * S06 / SD02 "Book this court?" — bottom sheet on phones, dialog on desktop. Repeats court and
 * time, then pre-computed times so nobody has to work out the rules. One booking takes the whole
 * court (decision #61).
 */
export function ConfirmBookingSheet({
  court,
  slot,
  sportName,
  today,
  when,
  settings,
  serverNow,
  quota,
  submitting,
  error,
  unavailableText,
  coolingDown = false,
  onConfirm,
  onClose,
}: ConfirmBookingSheetProps) {
  const lines = confirmLines({ slot, settings, serverNow, quota, when });
  const lineClass = 'flex items-start gap-3';
  const iconClass = 'mt-0.5 shrink-0 text-slate';

  return (
    <Sheet
      open
      onClose={onClose}
      title={<span className="font-display text-2xl md:text-[1.75rem]">Book this court?</span>}
      footer={
        <>
          <Button
            leadingIcon={Check}
            loading={submitting}
            disabled={Boolean(unavailableText) || coolingDown}
            onClick={onConfirm}
          >
            Book the court
          </Button>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
            className="max-md:border-transparent max-md:bg-transparent max-md:text-au-red"
          >
            Not now
          </Button>
        </>
      }
    >
      <DetailList
        tinted
        rows={[
          { icon: MapPin, label: 'Court', value: `${sportName} · ${court.name}` },
          { icon: Clock, label: 'Time', value: formatWhen(slot.start, slot.end, today) },
          { icon: LandPlot, label: 'Booking', value: 'The whole court, for you and your friends' },
        ]}
      />
      <ul className="mt-4 flex flex-col gap-3 text-[0.9375rem] text-charcoal md:text-base">
        {lines.started && (
          <li className={`${lineClass} font-semibold text-amber`}>
            <Timer aria-hidden="true" size={20} strokeWidth={2} className="mt-0.5 shrink-0" />
            {lines.started}
          </li>
        )}
        <li className={lineClass}>
          <Undo2 aria-hidden="true" size={20} strokeWidth={2} className={iconClass} />
          {lines.cancel}
        </li>
        {lines.quota && (
          <li className={lineClass}>
            <CalendarCheck aria-hidden="true" size={20} strokeWidth={2} className={iconClass} />
            {lines.quota}
          </li>
        )}
      </ul>
      {unavailableText ? (
        <p role="status" className="mt-4 font-semibold text-amber">
          {unavailableText}
        </p>
      ) : null}
      {error ? <Banner tone="danger" className="mt-4" text={getErrorMessage(error)} /> : null}
    </Sheet>
  );
}
