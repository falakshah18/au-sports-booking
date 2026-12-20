import { ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useRef, type Ref } from 'react';
import type { CourtSlots, Slot } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/time';
import { courtNoun, hourGroups, hourParts, slotKey, type HourGroup } from './bookingUtils';
import { SlotCell } from './SlotCell';
import { SlotsReadOnlyContext } from './slotsReadOnly';

export interface HourListProps {
  courts: CourtSlots[];
  /** Start of the open hour (only one at a time), or null. */
  openStart: string | null;
  onOpenChange: (start: string | null) => void;
  /** Hours that are over, before the latest one, are shown. */
  showEarlier: boolean;
  onToggleEarlier: () => void;
  selectedKey: string | null;
  highlightKey: string | null;
  onPick: (court: CourtSlots, slot: Slot) => void;
  ref?: Ref<HTMLDivElement>;
}

const sameStart = (a: string | null, b: string) => a !== null && Date.parse(a) === Date.parse(b);

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * AU Native time list (SPEC §4.5), phones and tablets: one row per start time. A row says how
 * many courts are free ("3 of 5 free") and, when the student has that hour, "Yours · Court 2".
 * Tapping a row opens it in place to show every court in words; only one hour is open at a time.
 * Hours that are over are short grey rows that say "Over" (not controls); all but the latest are
 * folded behind "Earlier".
 */
export function HourList({
  courts,
  openStart,
  onOpenChange,
  showEarlier,
  onToggleEarlier,
  selectedKey,
  highlightKey,
  onPick,
  ref,
}: HourListProps) {
  const listId = useId();
  const groups = hourGroups(courts);
  const pastGroups = groups.filter((group) => group.past);
  // The latest hour that is over stays as context; the ones before it fold behind "Earlier".
  const folded = pastGroups.slice(0, -1);
  const foldedStarts = new Set(folded.map((group) => group.start));
  const visible = showEarlier ? groups : groups.filter((group) => !foldedStarts.has(group.start));

  // Focus the first free court after a row is opened by the student (not on load).
  const focusOnOpen = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const start = focusOnOpen.current;
    if (!start || !sameStart(openStart, start)) return;
    focusOnOpen.current = null;
    const group = containerRef.current?.querySelector<HTMLElement>('[data-open-courts]');
    const buttons = Array.from(group?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const target =
      buttons.find((button) => button.dataset.state === 'open') ??
      buttons.find((button) => button.dataset.state === 'selected') ??
      buttons[0];
    target?.focus();
  }, [openStart]);

  const setRefs = useCallback(
    (element: HTMLDivElement | null) => {
      containerRef.current = element;
      if (typeof ref === 'function') ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );

  if (groups.length === 0) {
    return (
      <div ref={setRefs} className="border-t border-ink py-4 text-[0.9375rem] text-slate">
        No more times today.
      </div>
    );
  }

  return (
    <div ref={setRefs} className="border-t border-ink">
      {folded.length > 0 && (
        <button
          type="button"
          aria-expanded={showEarlier}
          aria-controls={listId}
          onClick={onToggleEarlier}
          className="flex min-h-11 w-full items-center justify-between rounded-au border-b border-line text-left text-sm font-semibold text-slate focus-visible:-outline-offset-3"
        >
          <span>{showEarlier ? 'Hide earlier times' : `Earlier times (${folded.length})`}</span>
          {showEarlier ? (
            <ChevronUp aria-hidden="true" size={18} strokeWidth={1.8} />
          ) : (
            <ChevronDown aria-hidden="true" size={18} strokeWidth={1.8} />
          )}
        </button>
      )}
      <ul id={listId} aria-label="Times">
        {visible.map((group) =>
          group.past ? (
            <PastRow key={group.start} group={group} highlightKey={highlightKey} />
          ) : (
            <HourRow
              key={group.start}
              group={group}
              courts={courts}
              open={sameStart(openStart, group.start)}
              onToggle={() => {
                if (sameStart(openStart, group.start)) {
                  onOpenChange(null);
                } else {
                  focusOnOpen.current = group.start;
                  onOpenChange(group.start);
                }
              }}
              selectedKey={selectedKey}
              highlightKey={highlightKey}
              onPick={onPick}
            />
          ),
        )}
      </ul>
    </div>
  );
}

function HourLabel({ start, className }: { start: string; className?: string }) {
  const { clock, period } = hourParts(start);
  return (
    <span className={cn('font-display text-[1.1875rem] leading-none font-semibold', className)}>
      {clock}{' '}
      <span
        className={cn(
          'ml-0.5 font-sans text-xs font-semibold tracking-[0.04em]',
          className ? undefined : 'text-slate',
        )}
      >
        {period}
      </span>
    </span>
  );
}

/** A past hour: 36px, dim, "Over". Not a control, so it is out of the tab order. */
function PastRow({ group, highlightKey }: { group: HourGroup; highlightKey: string | null }) {
  const highlighted =
    highlightKey !== null &&
    group.cells.some((cell) => slotKey(cell.court.venue_id, cell.slot.start) === highlightKey);
  const reveal = useCallback((element: HTMLLIElement | null) => {
    element?.scrollIntoView?.({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, []);
  return (
    <li
      ref={highlighted ? reveal : undefined}
      data-past
      data-highlighted={highlighted || undefined}
      className={cn(
        'flex h-9 items-center justify-between border-b border-line text-dim',
        highlighted && 'ring-4 ring-gold ring-offset-2 ring-offset-white',
      )}
    >
      <HourLabel start={group.start} className="text-dim" />
      <span className="sr-only">,</span> <span className="pr-0.5 text-sm">Over</span>
    </li>
  );
}

interface HourRowProps {
  group: HourGroup;
  courts: CourtSlots[];
  open: boolean;
  onToggle: () => void;
  selectedKey: string | null;
  highlightKey: string | null;
  onPick: (court: CourtSlots, slot: Slot) => void;
}

function HourRow({
  group,
  courts,
  open,
  onToggle,
  selectedKey,
  highlightKey,
  onPick,
}: HourRowProps) {
  const courtsId = useId();
  const readOnly = useContext(SlotsReadOnlyContext);
  const total = group.cells.length;
  const Chevron = open ? ChevronUp : ChevronDown;
  const time = formatTime(group.start);
  const showHint = group.free > 0 && !readOnly;
  return (
    <li data-hour={group.start} data-open={open || undefined}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={courtsId}
        onClick={onToggle}
        className={cn(
          // The ring sits inside the row: the open row reaches the screen edge, where an outside
          // ring would be cut off.
          'flex h-12 items-center justify-between gap-3 rounded-au text-left focus-visible:-outline-offset-3',
          open
            ? '-ml-5 w-[calc(100%+1.25rem)] bg-linear-to-r from-open-tint to-white pl-3 shadow-[inset_3px_0_0_var(--color-au-red)]'
            : 'w-full border-b border-line',
        )}
      >
        <HourLabel start={group.start} className={open ? 'text-au-red' : undefined} />
        <span className="flex items-center gap-2 text-sm text-slate">
          {group.mine && (
            <>
              <span className="sr-only">,</span>{' '}
              <span className="font-semibold text-au-red">Yours · {group.mine.name}</span>
              <span aria-hidden="true" className="h-3.5 w-px bg-line" />
            </>
          )}
          <span className="sr-only">,</span>{' '}
          <span className="text-ink">
            {group.free} of {total} <span className="sr-only">{courtNoun(courts, total)}</span> free
          </span>
          <Chevron aria-hidden="true" size={18} strokeWidth={1.8} className="shrink-0" />
        </span>
      </button>
      <div
        id={courtsId}
        role="group"
        aria-label={`${time} ${courtNoun(courts)}`}
        hidden={!open}
        data-open-courts={open || undefined}
        className="grid grid-cols-2 gap-[5px] border-b border-line pt-0.5 pb-2.5"
      >
        {open && (
          <>
            {group.cells.map(({ court, slot }) => {
              const key = slotKey(court.venue_id, slot.start);
              return (
                <SlotCell
                  key={key}
                  court={court}
                  slot={slot}
                  variant="court"
                  selected={key === selectedKey}
                  highlighted={key === highlightKey}
                  onPick={onPick}
                />
              );
            })}
            {showHint && (
              <p
                className={cn(
                  'flex items-center px-1 text-[0.78125rem] leading-[1.35] text-slate',
                  total % 2 === 0 && 'col-span-2 py-1',
                )}
              >
                Pick one court. It&apos;s yours for the hour.
              </p>
            )}
          </>
        )}
      </div>
    </li>
  );
}
