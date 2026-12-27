import { CalendarDays, Check, ChevronRight, Eye, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Banner, Button, IconButton, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminStudent, IdCardSide } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatShortDate } from '@/lib/time';
import { focusWasLost } from './focus';
import { IdThumb, IdZoomSheet } from './IdPhoto';
import { usePhotoStatuses, useSeenPhotos } from './photos';
import { useBulkApprove } from './queries';
import { studentName, renewalLabel } from './verificationModel';

export interface BulkDecisionPanelProps {
  students: AdminStudent[];
  today: string | undefined;
  layout: 'desktop' | 'mobile';
  onClose: () => void;
}

const LOOK_AGAIN = 'Tap the name and look at the front and back before ticking again.';

function plural(n: number) {
  return `${n} student${n === 1 ? '' : 's'}`;
}

/**
 * "Select several" (AM06): photo thumbnails with checkboxes, "Select all", a reminder to look at
 * the photos first, and one button with the exact count: "Approve 4". Everyone approved gets the
 * usual renewal date (approval date + 6 months, ADR-012); one-off dates are set one by one.
 * There is no bulk rejection (18 Dec 2026): every rejection needs its own reason, so it is done
 * one student at a time from the student's own page.
 *
 * A tick stands for photos that were drawn here: the row's thumbnail, or the preview. A student
 * who sends new photos is unticked, and can be ticked again only after the preview has shown the
 * new front and back. Being refused by the server never counts as having looked.
 */
export function BulkDecisionPanel({ students, today, layout, onClose }: BulkDecisionPanelProps) {
  const toast = useToast();
  const bulk = useBulkApprove();
  // Ticked student -> the upload time of the photos that were on screen at the tick.
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<AdminStudent | null>(null);
  // `student:upload time` the server called out of date.
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  // Each student's photos as first listed here: any other upload is new and needs the preview.
  const firstListed = useSeenPhotos(students);
  const thumbs = usePhotoStatuses();
  const previewed = usePhotoStatuses();

  const isRefused = (s: AdminStudent) => refused.has(`${s.id}:${s.id_card_uploaded_at}`);
  const isNew = (s: AdminStudent) => firstListed.at(s.id) !== s.id_card_uploaded_at;
  function canTick(s: AdminStudent): boolean {
    // No upload time (against the API's contract): there is nothing a tick could stand for.
    if (!s.id_card_uploaded_at || isRefused(s)) return false;
    const drawn = (side: IdCardSide) =>
      previewed.of(s.id, side, s.id_card_uploaded_at) === 'loaded';
    if (isNew(s)) return drawn('front') && drawn('back');
    return thumbs.of(s.id, 'front', s.id_card_uploaded_at) === 'loaded' || drawn('front');
  }
  /** Why the box can't be ticked, if it can't. */
  function note(s: AdminStudent): string | null {
    if (canTick(s)) return null;
    if (!s.id_card_uploaded_at) return "Can't be approved from this list.";
    if (isRefused(s) || isNew(s)) return 'New photos: tap the name and look at the front and back.';
    return thumbs.of(s.id, 'front', s.id_card_uploaded_at) === 'failed'
      ? "Photo couldn't load: tap the name to see it."
      : 'Loading photo…';
  }

  // New photos since the tick: untick at once, and say who.
  const outdated = students.filter((s) => {
    const at = selected.get(s.id);
    return at !== undefined && (at !== s.id_card_uploaded_at || isRefused(s));
  });
  if (outdated.length > 0) {
    const next = new Map(selected);
    for (const s of outdated) next.delete(s.id);
    setSelected(next);
    setProblem(
      `${outdated.map((s) => studentName(s)).join(', ')} sent new photos, so they are no longer ticked. ${LOOK_AGAIN}`,
    );
  }

  const chosen = students.filter((s) => selected.has(s.id));
  const count = chosen.length;
  const tickable = students.filter(canTick);
  const allSelected = tickable.length > 0 && tickable.every((s) => selected.has(s.id));
  // Worked out by the server from today, so it is the same for every waiting student.
  const until = students[0]?.proposed_verified_until ?? null;

  /** A tick keeps the upload time of the photos on screen now (#41). */
  function withTick(current: ReadonlyMap<string, string>, s: AdminStudent) {
    const next = new Map(current);
    if (s.id_card_uploaded_at) next.set(s.id, s.id_card_uploaded_at);
    return next;
  }

  function toggle(student: AdminStudent, on: boolean) {
    setSelected((current) => {
      if (on) return withTick(current, student);
      const next = new Map(current);
      next.delete(student.id);
      return next;
    });
  }

  // The waiting queue only lists students whose photos are on file, so each tick has a time.
  const checkedPhotos = chosen.map((s) => ({
    user_id: s.id,
    expected_id_card_uploaded_at: selected.get(s.id)!,
  }));

  /**
   * A sentence for each student left out for a reason the approver can act on: new photos after
   * they were looked at (#41; unticked until they have been looked at), or, staying ticked, the
   * rules never agreed to for this application (the API's INCOMPLETE: photos sent before the
   * rules came first; they agree on /terms and keep their place). Rules published after a student agreed never leave anyone out (open item 23, 19 Dec
   * 2026). Anything else (already decided, not found) is not worth a sentence.
   */
  function keepLeftOut(skipped: { id: string; reason: string }[]): boolean {
    const changed = skipped.filter((s) => s.reason === 'PHOTOS_CHANGED').map((s) => s.id);
    const owing = skipped.filter((s) => s.reason === 'INCOMPLETE').map((s) => s.id);
    if (changed.length === 0 && owing.length === 0) return false;
    const sentences: string[] = [];
    if (changed.length > 0) {
      const names = students.filter((s) => changed.includes(s.id)).map((s) => studentName(s));
      sentences.push(
        `${names.join(', ')} sent new photos after you looked, so they were not approved. ${LOOK_AGAIN}`,
      );
    }
    if (owing.length > 0) {
      sentences.push(
        `${plural(owing.length)} ${owing.length === 1 ? "hasn't" : "haven't"} agreed to the rules yet and ${owing.length === 1 ? 'was' : 'were'} left out. The app asks them when they next open it.`,
      );
    }
    setProblem(sentences.join(' '));
    setRefused(
      (current) =>
        new Set([
          ...current,
          ...checkedPhotos
            .filter((c) => changed.includes(c.user_id))
            .map((c) => `${c.user_id}:${c.expected_id_card_uploaded_at}`),
        ]),
    );
    setSelected(
      new Map(
        checkedPhotos
          .filter((c) => owing.includes(c.user_id))
          .map((c) => [c.user_id, c.expected_id_card_uploaded_at]),
      ),
    );
    return true;
  }

  // From the tap until the approval settles: "Stop selecting" would otherwise unmount the panel
  // mid-request, and `isPending` only arrives with a later render.
  const approving = useRef(false);

  function close() {
    if (approving.current || bulk.isPending) return;
    onClose();
  }

  async function approve() {
    if (approving.current || bulk.isPending || count === 0) return;
    setProblem(null);
    approving.current = true;
    try {
      const result = await bulk.mutateAsync({ students: checkedPhotos, verified_until: null });
      if (result.approved_count > 0) {
        toast.show({
          message: `Approved ${plural(result.approved_count)}`,
          icon: Check,
          tone: 'success',
        });
      }
      if (keepLeftOut(result.skipped)) return;
      // Everyone ticked was already decided by someone else (#41): say so instead of closing silently.
      if (result.approved_count === 0) {
        toast.show({
          message: 'Nobody was approved: they were already decided.',
          icon: X,
          tone: 'neutral',
        });
      }
      onClose();
    } catch (error) {
      setProblem(getErrorMessage(error));
    } finally {
      approving.current = false;
    }
  }

  const previewVersion =
    preview && (students.find((s) => s.id === preview.id) ?? preview).id_card_uploaded_at;

  // "Select several" goes away when tapped (review of #354, round 3): focus moves to this title.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusWasLost()) titleRef.current?.focus();
  }, []);

  return (
    <section
      aria-labelledby="bulk-title"
      className="flex flex-col gap-4 pb-28 lg:pb-0 [@media(max-height:500px)]:pb-0"
    >
      <div className="flex items-center gap-2">
        <IconButton
          icon={X}
          label="Stop selecting"
          disabled={bulk.isPending}
          onClick={close}
          className="-ml-2"
        />
        <h2
          id="bulk-title"
          ref={titleRef}
          tabIndex={-1}
          className="flex-1 font-display text-[1.5rem] leading-tight font-normal text-ink"
        >
          Select students
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSelected(allSelected ? new Map() : tickable.reduce(withTick, selected))}
        >
          {allSelected ? 'Clear all' : 'Select all'}
        </Button>
      </div>

      <Banner
        tone="gold"
        icon={Eye}
        text="Only tick students whose photos you have looked at. Tap a name to see their photos."
      />
      {problem && <Banner tone="warn" text={problem} />}

      <ul className="flex flex-col gap-3">
        {students.map((student) => {
          const checked = selected.has(student.id);
          return (
            <li
              key={student.id}
              className={cn(
                'flex items-center gap-2 rounded-au border py-2 pr-2 pl-1 transition-colors',
                checked ? 'border-green-line bg-green-tint' : 'border-line bg-white',
              )}
            >
              <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && !canTick(student)}
                  onChange={(event) => toggle(student, event.target.checked)}
                  className="size-6 cursor-pointer accent-au-red disabled:cursor-default"
                />
                <span className="sr-only">Select {studentName(student)}</span>
              </label>
              <IdThumb
                userId={student.id}
                version={student.id_card_uploaded_at}
                onStatus={(status) =>
                  thumbs.report(student.id, 'front', student.id_card_uploaded_at, status)
                }
              />
              <button
                type="button"
                onClick={() => setPreview(student)}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-au px-2 text-left hover:bg-black/5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">
                    {studentName(student)}
                  </span>
                  <span className="block truncate text-sm text-slate">{student.email}</span>
                  {note(student) && (
                    <span className="block text-sm font-semibold text-charcoal">
                      {note(student)}
                    </span>
                  )}
                </span>
                <ChevronRight
                  aria-hidden="true"
                  size={20}
                  strokeWidth={2}
                  className="shrink-0 text-slate"
                />
                <span className="sr-only">, see photos</span>
              </button>
            </li>
          );
        })}
      </ul>

      {until && (
        <p className="flex items-center gap-2 text-[0.9375rem] text-charcoal">
          <CalendarDays
            aria-hidden="true"
            size={18}
            strokeWidth={2}
            className="shrink-0 text-slate"
          />
          <span>
            Everyone you approve can book until{' '}
            <strong className="text-ink">{formatShortDate(until)}</strong>{' '}
            <span className="text-slate">({renewalLabel(until, today)})</span>
          </span>
        </p>
      )}

      <div
        // index.css lifts toasts above a bar marked like this (raters, 22 Dec 2026).
        data-action-bar=""
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-white py-3',
          layout === 'mobile'
            ? // 20 px like the page content (it was 16), more in a notched phone held sideways.
              // On a short screen the tabs scroll with the page, so the bar joins the page too
              // (as the review bar does) instead of floating 64 px up over the list, edge to edge.
              'fixed inset-x-0 bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] z-20 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] ' +
                '[@media(max-height:500px)]:static [@media(max-height:500px)]:-mr-[max(1.25rem,env(safe-area-inset-right))] [@media(max-height:500px)]:-ml-[max(1.25rem,env(safe-area-inset-left))] [@media(max-height:500px)]:border-b'
            : 'sticky bottom-0 rounded-au border px-5',
        )}
      >
        <p className="font-semibold whitespace-nowrap text-ink" aria-live="polite">
          {count} selected
        </p>
        <div className="flex grow justify-end *:whitespace-nowrap">
          <Button
            variant="success"
            leadingIcon={Check}
            disabled={count === 0}
            loading={bulk.isPending}
            onClick={() => void approve()}
          >
            Approve {plural(count)}
          </Button>
        </div>
      </div>

      {preview && (
        <IdZoomSheet
          userId={preview.id}
          // As the list has them now, so photos sent since the preview opened show in it.
          version={previewVersion}
          name={studentName(preview)}
          detail={preview.email}
          initialSide="front"
          onClose={() => setPreview(null)}
          onStatus={(side, status) => previewed.report(preview.id, side, previewVersion, status)}
        />
      )}
    </section>
  );
}
