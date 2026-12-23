import { CalendarX2, Mail, MapPin, RefreshCw } from 'lucide-react';
import { type MouseEvent } from 'react';
import { Card, Tag, type TagTone } from '@/components/ui';
import { dayLabel } from '@/features/history/dates';
import { hhmmToMinutes } from '@/lib/time';
import {
  compactHhmmRange,
  courtsLabel,
  longShortDate,
  weekdaysPhrase,
  type BlockGroup,
} from './blockModel';

const REASON_TONES: TagTone[] = ['gold', 'blue', 'neutral'];

/** A stable, decorative colour per reason (the reason is always written out). */
function reasonTone(reason: string): TagTone {
  let hash = 0;
  for (const char of reason) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return REASON_TONES[hash % REASON_TONES.length];
}

export interface BlockCardProps {
  group: BlockGroup;
  /** Server "now" for Today / Tomorrow labels. */
  now?: number;
  opening: string;
  closing: string;
  onEdit?: (event: MouseEvent<HTMLButtonElement>) => void;
  onRemove?: () => void;
}

/** One "Coming up" block (AD04 / AM07): when, courts, reason tag, who was told, Edit / Remove. */
export function BlockCard({ group, now, opening, closing, onEdit, onRemove }: BlockCardProps) {
  const allDay =
    hhmmToMinutes(group.start) <= hhmmToMinutes(opening) &&
    hhmmToMinutes(group.end) >= hhmmToMinutes(closing);
  const time = allDay ? 'all day' : compactHhmmRange(group.start, group.end);
  const Icon = group.isSeries ? RefreshCw : CalendarX2;
  const when = group.isSeries
    ? `Every ${weekdaysPhrase(group.weekdays)} · ${time}`
    : `${dayLabel(group.dates[0], now)} · ${time}`;
  const told = group.cancelledStudents;
  const toldText =
    told === undefined
      ? null
      : told === 0
        ? 'No bookings affected'
        : `${told} ${told === 1 ? 'student' : 'students'} told by email`;

  return (
    <Card as="li" padding="md">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <p className="flex items-center gap-2 text-lg font-semibold text-ink">
          <Icon aria-hidden="true" size={20} strokeWidth={2} className="shrink-0 text-charcoal" />
          {group.isSeries && <span className="sr-only">Repeating block:</span>}
          {when}
        </p>
        {/* Up to 120 characters (H22): it wraps instead of running out of the card. */}
        <Tag
          tone={reasonTone(group.reason)}
          className="max-w-full rounded-au! text-left whitespace-normal! [overflow-wrap:anywhere]"
        >
          {group.reason}
        </Tag>
      </div>
      <p className="mt-1.5 flex items-start gap-2 text-slate">
        <MapPin aria-hidden="true" size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
        <span>
          {courtsLabel(group.courts)}
          {group.isSeries && ` · until ${longShortDate(group.until)}`}
        </span>
      </p>
      {toldText && (
        <p className="mt-1 flex items-center gap-2 text-[0.9375rem] text-slate">
          <Mail aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
          {toldText}
        </p>
      )}
      {(onEdit || onRemove) && (
        <div className="mt-2 -ml-3 flex gap-1">
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              aria-label={`Edit block: ${when}, ${group.reason}`}
              className="min-h-11 rounded-au px-3 font-semibold text-au-red hover:bg-au-red-tint"
            >
              Edit
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove block: ${when}, ${group.reason}`}
              className="min-h-11 rounded-au px-3 font-semibold text-charcoal hover:bg-paper"
            >
              Remove block
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
