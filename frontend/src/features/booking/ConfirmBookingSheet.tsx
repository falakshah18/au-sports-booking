import { SportMark } from '@/components/brand/SportMark';
import { sportMeta } from '@/components/brand/sportMeta';
import { Banner, Button, Sheet } from '@/components/ui';
import { getErrorMessage } from '@/lib/api';
import type { CourtSlots, IsoDate, PublicSettings, Slot } from '@/lib/api/types';
import { toIstDateString } from '@/lib/time';
import { confirmQuotaSentence, sheetDay } from './bookingCopy';
import { confirmLines, formatSlotRange, type QuotaSummary } from './bookingUtils';
import { DetailRows, type DetailRowsItem } from './DetailList';

/** The detail a "Change" link sends the student back to. */
export type ConfirmChangeField = 'sport' | 'court' | 'day' | 'time';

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
  /**
   * "Change" on the Sport, Court, Day and Time rows. The page closes the sheet and moves focus to
   * that control (SPEC §4.6). Without it the rows have no Change links.
   */
  onChange?: (field: ConfirmChangeField) => void;
}

/**
 * S06 / SD02 "Book this court?" in AU Native (SPEC §4.6): bottom sheet on phones, dialog on
 * desktop. Sport, court, day, time and where, each with a Change link, then one note with the
 * whole-court line and the quota sentence. One booking takes the whole court (decision #61).
 * Only two more lines can appear, when they matter: the amber "already started" warning and
 * "Cancelling is turned off…" when the office has switched self-cancel off.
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
  onChange,
}: ConfirmBookingSheetProps) {
  const lines = confirmLines({ slot, settings, serverNow, quota, when });
  const quotaSentence = confirmQuotaSentence(quota, when);
  const { where } = sportMeta(sportName);
  const change = (field: ConfirmChangeField) => (onChange ? () => onChange(field) : undefined);
  const rows: DetailRowsItem[] = [
    { label: 'Sport', value: sportName, onChange: change('sport') },
    { label: 'Court', value: court.name, onChange: change('court') },
    {
      label: 'Day',
      value: sheetDay(toIstDateString(slot.start), today),
      onChange: change('day'),
    },
    { label: 'Time', value: formatSlotRange(slot.start, slot.end), onChange: change('time') },
  ];
  if (where) rows.push({ label: 'Where', value: where });

  return (
    <Sheet
      open
      onClose={onClose}
      variant="native"
      eyebrow="Check before you book"
      titleMark={<SportMark sportName={sportName} size={54} mode="on" />}
      title="Book this court?"
      footer={
        <>
          <Button
            fullWidth
            loading={submitting}
            disabled={Boolean(unavailableText) || coolingDown}
            onClick={onConfirm}
          >
            Book the court
          </Button>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-au text-[1.03125rem] font-semibold text-ink hover:bg-offwhite active:bg-offwhite disabled:cursor-not-allowed disabled:opacity-50"
          >
            Not now
          </button>
        </>
      }
    >
      <DetailRows className="mt-1.5" rows={rows} />
      {lines.started && (
        <p className="mt-3 text-sm leading-[1.45] font-semibold text-amber">{lines.started}</p>
      )}
      {/* Each sentence is its own span, so it can be found and read on its own. */}
      <p className="mt-3 text-sm leading-[1.45] text-charcoal">
        <span>The whole court, for you and your friends.</span>
        {quotaSentence && <span> {quotaSentence}</span>}
      </p>
      {/* No cancel-window line (the prototype has none; My bookings shows "Free cancellation
          until …" on the row). Only the case that changes the decision is said here. */}
      {!settings.enable_self_cancellation && (
        <p className="mt-1.5 text-sm leading-[1.45] text-charcoal">{lines.cancel}</p>
      )}
      {unavailableText ? (
        <p role="status" className="mt-3 text-sm font-semibold text-amber">
          {unavailableText}
        </p>
      ) : null}
      {error ? <Banner tone="danger" className="mt-3" text={getErrorMessage(error)} /> : null}
    </Sheet>
  );
}
