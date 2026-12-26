import { CalendarDays, Check, ChevronRight, Eye, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Banner, Button, IconButton, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminStudent } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatShortDate } from '@/lib/time';
import { focusWasLost } from './focus';
import { IdThumb, IdZoomSheet } from './IdPhoto';
import { useSeenPhotos } from './photos';
import { useBulkApprove } from './queries';
import { studentName, renewalLabel } from './verificationModel';

export interface BulkDecisionPanelProps {
  students: AdminStudent[];
  today: string | undefined;
  layout: 'desktop' | 'mobile';
  onClose: () => void;
  /**
   * Called with the students about to be approved, before the request, so the page doesn't say
   * "Someone else already checked this student" about the approver's own decisions.
   */
  onDeciding?: (ids: string[]) => void;
}

function plural(n: number) {
  return `${n} student${n === 1 ? '' : 's'}`;
}

/**
 * "Select several" (AM06): photo thumbnails with checkboxes, "Select all", a reminder to look at
 * the photos first, and one button with the exact count: "Approve 4". Everyone approved gets the
 * usual renewal date (approval date + 6 months, ADR-012); one-off dates are set one by one.
 * There is no bulk rejection (18 Dec 2026): every rejection needs its own reason, so it is done
 * one student at a time from the student's own page.
 */
export function BulkDecisionPanel({
  students,
  today,
  layout,
  onClose,
  onDeciding,
}: BulkDecisionPanelProps) {
  const toast = useToast();
  const bulk = useBulkApprove();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<AdminStudent | null>(null);
  // What each row showed first, or at the last preview: a tick says "I looked at these".
  const photosSeen = useSeenPhotos(students);

  const chosen = students.filter((s) => selected.has(s.id));
  const count = chosen.length;
  const allSelected = students.length > 0 && count === students.length;
  // Worked out by the server from today, so it is the same for every waiting student.
  const until = students[0]?.proposed_verified_until ?? null;

  function toggle(id: string, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // The waiting queue only lists students whose photos are on file, so each has the time of the
  // photos the approver looked at (required by #41).
  const checkedPhotos = chosen.flatMap((s) => {
    const at = photosSeen.at(s.id);
    return at ? [{ user_id: s.id, expected_id_card_uploaded_at: at }] : [];
  });

  /**
   * Students left out for a reason the approver can act on stay ticked, with a sentence each: new
   * photos after they were looked at (#41), or the rules never agreed to for this application (the
   * API's INCOMPLETE: photos sent before the rules came first; they agree on /terms and keep their
   * place). Rules published after a student agreed never leave anyone out (open item 23, 19 Dec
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
        `${names.join(', ')} sent new photos after you looked, so they were not approved. Tap the name to check the new photos.`,
      );
    }
    if (owing.length > 0) {
      sentences.push(
        `${plural(owing.length)} ${owing.length === 1 ? "hasn't" : "haven't"} agreed to the rules yet and ${owing.length === 1 ? 'was' : 'were'} left out. The app asks them when they next open it.`,
      );
    }
    setProblem(sentences.join(' '));
    setSelected(new Set([...changed, ...owing]));
    photosSeen.refuse(changed);
    return true;
  }

  async function approve() {
    setProblem(null);
    if (bulk.isPending || count === 0) return;
    onDeciding?.(checkedPhotos.map((s) => s.user_id));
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
    }
  }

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
        <IconButton icon={X} label="Stop selecting" onClick={onClose} className="-ml-2" />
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
          onClick={() => setSelected(allSelected ? new Set() : new Set(students.map((s) => s.id)))}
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
                  onChange={(event) => toggle(student.id, event.target.checked)}
                  className="size-6 cursor-pointer accent-au-red"
                />
                <span className="sr-only">Select {studentName(student)}</span>
              </label>
              <IdThumb userId={student.id} version={student.id_card_uploaded_at} />
              <button
                type="button"
                onClick={() => {
                  photosSeen.look(student);
                  setPreview(student);
                }}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-au px-2 text-left hover:bg-black/5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">
                    {studentName(student)}
                  </span>
                  <span className="block truncate text-sm text-slate">{student.email}</span>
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
          version={(students.find((s) => s.id === preview.id) ?? preview).id_card_uploaded_at}
          name={studentName(preview)}
          detail={preview.email}
          initialSide="front"
          onClose={() => setPreview(null)}
        />
      )}
    </section>
  );
}
