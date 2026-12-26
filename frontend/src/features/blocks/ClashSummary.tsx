import { ChevronDown, CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { StaffBookingTag } from '@/components/StaffBookingTag';
import { Spinner } from '@/components/ui';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import type { BlockPreview } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import type { LoadFailure } from '@/lib/useLoadFailure';
import { formatDate, formatTimeRange, toIstDateString } from '@/lib/time';
import { blockErrorText, bookersPhrase, listShortDates, previewRefuses } from './blockModel';

/** The create preview (`can_create`) or the edit preview (`can_update`) — same clash fields. */
export type ClashPreview = Pick<
  BlockPreview,
  'affected_bookings_count' | 'affected_students_count' | 'bookings' | 'block_conflicts'
> & { can_create?: boolean; can_update?: boolean };

export interface ClashSummaryProps {
  preview: ClashPreview | undefined;
  /** First load for the current courts/times (no data to show yet). */
  loading: boolean;
  error: unknown;
  /**
   * Asks a failed check again (its useLoadFailure). Left out when asking again would only get the
   * same refusal (a block in the past): then the message has no Try again (F-02).
   */
  retry?: Pick<LoadFailure, 'tryAgain' | 'trying' | 'failures'>;
  /** Form not complete yet — nothing to check. */
  idle: boolean;
  /** 'panel' shows a "See who" list; 'wizard' shows a short line of names (AM09). */
  variant: 'panel' | 'wizard';
  venueName: (venueId: number) => string;
}

/** The clash check (`<ClashSummary>`): who is affected before saving the block. */
export function ClashSummary(props: ClashSummaryProps) {
  // A Try again that worked takes its message away: focus moves to what the check found.
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box}>
      <ClashBody {...props} answerBox={() => box.current} />
    </div>
  );
}

function ClashBody({
  preview,
  loading,
  error,
  retry,
  idle,
  variant,
  venueName,
  answerBox,
}: ClashSummaryProps & { answerBox: () => HTMLElement | null }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  /** "Badminton · Court 1" for a court in the picker; a retired court falls back to its own name. */
  const knownVenue = (id: number) => {
    const name = venueName(id);
    return name === 'Court' ? null : name;
  };

  if (idle) {
    return (
      <p className="rounded-au border border-dashed border-line-strong bg-white p-4 text-[0.9375rem] text-slate">
        Pick the courts and times to see if anyone has booked them.
      </p>
    );
  }
  if (error) {
    return (
      <div
        role="alert"
        className="flex gap-2 rounded-au border border-danger/30 bg-danger-tint p-4"
      >
        <CircleAlert
          aria-hidden="true"
          size={20}
          strokeWidth={2}
          className="mt-0.5 shrink-0 text-danger"
        />
        <div className="min-w-0 flex-1">
          <p className="text-ink">{blockErrorText(error)}</p>
          {retry && (
            <div className="mt-3 flex flex-wrap gap-2">
              <TryAgainButton
                retry={retry}
                failedText="Still couldn't check."
                focusTarget={answerBox}
              />
            </div>
          )}
        </div>
      </div>
    );
  }
  if (loading || !preview) {
    return (
      <div className="flex items-center gap-2 rounded-au border border-line bg-white p-4 text-slate">
        <Spinner size={20} label={null} />
        <span role="status">Checking who has booked these times…</span>
      </div>
    );
  }

  if (previewRefuses(preview)) {
    const conflicts = preview.block_conflicts;
    return (
      <div
        role="alert"
        className="flex gap-2 rounded-au border border-danger/30 bg-danger-tint p-4"
      >
        <CircleAlert
          aria-hidden="true"
          size={20}
          strokeWidth={2}
          className="mt-0.5 shrink-0 text-danger"
        />
        <div>
          <p className="font-semibold text-ink">
            This overlaps another block on the same court. Change the time or edit that block.
          </p>
          {conflicts.length > 0 && (
            <ul className="mt-1 flex flex-col gap-1 text-[0.9375rem] text-charcoal">
              {conflicts.slice(0, 5).map((c) => (
                <li key={c.block_id}>
                  {knownVenue(c.venue_id) ?? c.venue_name} · {formatDate(c.start_time)},{' '}
                  {formatTimeRange(c.start_time, c.end_time)} — “{c.reason}”
                </li>
              ))}
              {conflicts.length > 5 && <li>and {conflicts.length - 5} more</li>}
            </ul>
          )}
        </div>
      </div>
    );
  }

  const bookings = preview.affected_bookings_count;
  const students = preview.affected_students_count;
  if (bookings === 0) {
    return (
      <div
        role="status"
        className="flex gap-2 rounded-au border border-green-line bg-green-tint p-4"
      >
        <CircleCheck
          aria-hidden="true"
          size={20}
          strokeWidth={2}
          className="mt-0.5 shrink-0 text-green"
        />
        <div>
          <p className="font-semibold text-green">No one has booked these times</p>
          <p className="mt-0.5 text-[0.9375rem] text-charcoal">No bookings will be cancelled.</p>
        </div>
      </div>
    );
  }

  const dates = listShortDates(preview.bookings.map((b) => toIstDateString(b.start_time)));
  const title =
    students === 1
      ? '1 student has booked these times'
      : `${students} students have booked these times`;
  const what =
    bookings === 1
      ? `Their booking on ${dates} will be cancelled`
      : `Their ${bookings === students ? '' : `${bookings} `}bookings on ${dates} will be cancelled`;
  const who = students === 1 ? 'they get' : 'each gets';

  return (
    <div role="status" className="rounded-au border border-amber-line bg-amber-tint p-4">
      <p className="flex items-start gap-2 font-semibold text-amber">
        <TriangleAlert aria-hidden="true" size={20} strokeWidth={2} className="mt-0.5 shrink-0" />
        {title}
      </p>
      <p className="mt-1 text-[0.9375rem] text-ink">
        {what}
        {variant === 'wizard'
          ? `. ${who === 'they get' ? 'They get' : 'Each gets'} an email with your reason.`
          : ` and ${who} an email with your reason.`}
      </p>
      {variant === 'wizard' ? (
        <p className="mt-2 text-sm text-slate">
          {/* A staff member's own booking says so in words (open item 35). */}
          {bookersPhrase(preview.bookings)}
        </p>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((v) => !v)}
            className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-md font-semibold text-amber hover:underline"
          >
            See who
            <ChevronDown
              aria-hidden="true"
              size={18}
              strokeWidth={2}
              className={cn('transition-transform', open && 'rotate-180')}
            />
          </button>
          {open && (
            <ul
              id={listId}
              className="mt-1 flex max-h-56 flex-col gap-1 overflow-y-auto text-[0.9375rem]"
            >
              {preview.bookings.map((b) => (
                <li key={b.booking_id} className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-ink">{b.student_name}</span>
                  {b.booked_by_staff && <StaffBookingTag />}
                  <span className="text-slate">
                    {b.sport_name} · {b.venue_name} · {formatDate(b.start_time)},{' '}
                    {formatTimeRange(b.start_time, b.end_time)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
