import { Minus, Plus, MapPin } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { SportPhoto } from '@/components/brand/SportPhoto';
import { sportMeta } from '@/components/brand/sportMeta';
import { Banner, Button, Sheet } from '@/components/ui';
import { getErrorMessage } from '@/lib/api';
import { isCheckingLocation, subscribeLocationCheck } from '@/lib/location';
import {
  MAX_COMPANIONS,
  type CourtSlots,
  type IsoDate,
  type PublicSettings,
  type Slot,
} from '@/lib/api/types';
import { toIstDateString } from '@/lib/time';
import { confirmQuotaSentence, sheetDay } from './bookingCopy';
import { confirmLines, formatSlotRange, hourParts, type QuotaSummary } from './bookingUtils';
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
  onConfirm: (companions: number) => void;
  onClose: () => void;
  /**
   * "Change" on the Sport, Court, Day and Time rows. The page closes the sheet and moves focus to
   * that control (SPEC §4.6). Without it the rows have no Change links.
   */
  onChange?: (field: ConfirmChangeField) => void;
}

/** "6–7 PM" on the button when both ends are on the hour and the same half of the day. */
function buttonRange(start: string, end: string): string {
  const from = hourParts(start);
  const to = hourParts(end);
  if (from.period === to.period && from.clock.endsWith(':00') && to.clock.endsWith(':00')) {
    return `${from.clock.slice(0, -3)}–${to.clock.slice(0, -3)} ${to.period}`;
  }
  return formatSlotRange(start, end);
}

/**
 * S06 / SD02 "Book this court?": bottom sheet on phones, dialog on desktop. The court's photo with
 * where it is, then Sport, Court, Day and Time (each with a Change link) and what a booking is,
 * then one note (bring your ID, and what it does to today's limit) and one button that names the
 * court and time. One booking takes the whole court (decision #61). Only two more lines can
 * appear, when they matter: the amber "already started" warning and "Cancelling is turned off…"
 * when the office has switched self-cancel off.
 */
/**
 * Keeps the box a whole number from 0 to MAX_COMPANIONS (50, the server's cap): digits only, no
 * leading zeros, and a larger count becomes the cap. The box always shows a number (0 = just you),
 * so there is no empty/invalid state and no range sentence under it (24 Dec 2026, Naman); the
 * helper line says the cap in plain words (F-09, 25 Dec 2026).
 */
function wholeNumberText(raw: string): string {
  const digits = raw.replace(/^0+(?=\d)/, '');
  if (digits === '') return '0';
  return Number(digits) > MAX_COMPANIONS ? String(MAX_COMPANIONS) : digits;
}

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
  const [companionsText, setCompanionsText] = useState('0');
  const companionsInputId = useId();
  const companions = Number(companionsText);
  const checkingLocation = useSyncExternalStore(
    subscribeLocationCheck,
    isCheckingLocation,
    () => false,
  );
  const lines = confirmLines({ slot, settings, serverNow, quota, when });
  // A new error appears under the details: bring it into view in the scroll area (raters, 22 Dec
  // 2026: it rendered below the visible part of the sheet).
  const errorRef = useRef<HTMLDivElement>(null);
  const errorText = error ? getErrorMessage(error) : null;
  useEffect(() => {
    if (errorText) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [errorText]);
  const quotaSentence = confirmQuotaSentence(quota, when);
  const { where, photo } = sportMeta(sportName);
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
  // With a photo, where it is sits on the photo; without one it is a row.
  if (where && !photo) rows.push({ label: 'Where', value: where });
  rows.push({ label: 'Booking', value: 'The whole court, for you and your friends' });

  return (
    <Sheet
      open
      onClose={onClose}
      closeOnBack
      variant="native"
      eyebrow="Check and confirm"
      media={
        photo ? (
          // Left out on screens under 640px tall (Sheet hides media under 500px), so the details
          // come first on a small phone or one held sideways (raters, 22 Dec 2026).
          <div className="relative aspect-[16/7] overflow-hidden rounded-md [@media(max-height:640px)]:hidden">
            <SportPhoto sportName={sportName} width={400} height={175} loading="eager" />
            {where && (
              <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-[rgba(20,22,26,0.62)] px-2.5 py-1 text-[0.75rem] text-white">
                <MapPin aria-hidden="true" size={13} strokeWidth={2} />
                {where}
              </span>
            )}
          </div>
        ) : undefined
      }
      title="Book this court?"
      footer={
        <Button
          fullWidth
          loading={submitting}
          disabled={Boolean(unavailableText) || coolingDown}
          onClick={() => onConfirm(companions)}
        >
          Book {court.name}, {buttonRange(slot.start, slot.end)}
        </Button>
      }
    >
      <DetailRows className="mt-1" rows={rows} />
      <div className="mt-3.5 rounded-au border border-line bg-paper p-3">
        <label
          htmlFor={companionsInputId}
          className="block text-[0.9375rem] font-semibold text-ink"
        >
          How many people are coming with you?
        </label>
        <p className="mt-0.5 text-[0.8125rem] text-slate">
          Enter 0 if playing alone, or a tentative number up to {MAX_COMPANIONS}.
        </p>
        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            aria-label="Fewer people"
            disabled={companions <= 0}
            onClick={() => setCompanionsText((text) => String(Math.max(0, Number(text) - 1)))}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-au border border-line-strong bg-white text-ink transition-colors hover:border-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Minus aria-hidden="true" size={18} strokeWidth={2} />
          </button>
          <input
            id={companionsInputId}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            value={companionsText}
            onChange={(e) => {
              // Only digits: a decimal, sign or letter never enters the box.
              if (/^\d*$/.test(e.target.value)) {
                setCompanionsText(wholeNumberText(e.target.value));
              }
            }}
            // The app's focus ring (`:focus-visible`, styles/index.css), as on every control, and a
            // darker border with it (F-10, 25 Dec 2026: the border alone was the only sign).
            className="h-11 min-w-0 flex-1 rounded-au border border-line-strong bg-white px-3 text-center text-[1rem] font-semibold text-ink tabular-nums focus:border-ink"
          />
          <button
            type="button"
            aria-label="More people"
            disabled={companions >= MAX_COMPANIONS}
            onClick={() =>
              setCompanionsText((text) => String(Math.min(MAX_COMPANIONS, Number(text) + 1)))
            }
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-au border border-line-strong bg-white text-ink transition-colors hover:border-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus aria-hidden="true" size={18} strokeWidth={2} />
          </button>
        </div>
        {/* Screen readers still hear the count change when the stepper is tapped: the visible
            range/party-size sentence under the box is gone (24 Dec 2026), so the count lives in
            this visually hidden status instead of leaving the −/+ buttons silent (WCAG 4.1.3). */}
        <p role="status" className="sr-only">
          {companions === 0
            ? 'Just you.'
            : `${companions} ${companions === 1 ? 'person' : 'people'} coming with you.`}
        </p>
      </div>
      {lines.started && (
        <p className="mt-3 text-sm leading-[1.45] font-semibold text-amber">{lines.started}</p>
      )}
      {/* Each sentence is its own span, so it can be found and read on its own. */}
      <p className="mt-3 text-[0.875rem] leading-[1.45] text-slate">
        <span>Bring your Ahmedabad University ID card.</span>
        {quotaSentence && <span> {quotaSentence}</span>}
      </p>
      {!settings.enable_self_cancellation && (
        <p className="mt-1.5 text-[0.875rem] leading-[1.45] text-slate">{lines.cancel}</p>
      )}
      {unavailableText ? (
        <p role="status" className="mt-3 text-sm font-semibold text-amber">
          {unavailableText}
        </p>
      ) : null}
      {/* One persistent live region so screen readers reliably announce "Booking…" and the GPS
          wait hint (the button keeps focus while busy: aria-disabled, not disabled). */}
      <p
        role="status"
        className={submitting && checkingLocation ? 'mt-3 text-sm text-slate' : 'sr-only'}
      >
        {submitting ? (checkingLocation ? 'Checking your location…' : 'Booking…') : ''}
      </p>
      {errorText ? (
        <div ref={errorRef} className="scroll-mb-4">
          <Banner tone="danger" className="mt-3" text={errorText} />
        </div>
      ) : null}
    </Sheet>
  );
}
