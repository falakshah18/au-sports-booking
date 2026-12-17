import { CalendarDays, Check, ChevronRight, Eye, X } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, IconButton, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminStudent, RejectionCode } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { formatShortDate } from '@/lib/time';
import { IdThumb, IdZoomSheet } from './IdPhoto';
import { useBulkApprove, useBulkReject } from './queries';
import { RejectSheet } from './RejectSheet';
import { studentName, renewalLabel } from './verificationModel';

export interface BulkDecisionPanelProps {
  students: AdminStudent[];
  today: string | undefined;
  layout: 'desktop' | 'mobile';
  onClose: () => void;
  /**
   * Called with the students about to be approved or rejected, before the request, so the page
   * doesn't say "Someone else already checked this student" about the approver's own decisions.
   */
  onDeciding?: (ids: string[]) => void;
}

function plural(n: number) {
  return `${n} student${n === 1 ? '' : 's'}`;
}

/**
 * "Select several" (AM06): photo thumbnails with checkboxes, "Select all", a reminder to look at
 * the photos first, and two buttons with the exact count: "Reject 4…" (one reason for all of
 * them) and "Approve 4". Everyone approved gets the usual renewal date (approval date + 6 months,
 * ADR-012); one-off dates are set one by one.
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
  const bulkReject = useBulkReject();
  const [rejecting, setRejecting] = useState(false);
  const busy = bulk.isPending || bulkReject.isPending;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<AdminStudent | null>(null);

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
  const checkedPhotos = chosen.flatMap((s) =>
    s.id_card_uploaded_at
      ? [{ user_id: s.id, expected_id_card_uploaded_at: s.id_card_uploaded_at }]
      : [],
  );

  /** Only a student whose photos changed after they were looked at is left out (#41). */
  function keepChanged(skipped: { id: string; reason: string }[], verb: string): boolean {
    const changed = skipped.filter((s) => s.reason === 'PHOTOS_CHANGED').map((s) => s.id);
    if (changed.length === 0) return false;
    const names = students.filter((s) => changed.includes(s.id)).map((s) => studentName(s));
    setProblem(
      `${names.join(', ')} sent new photos after you looked, so they were not ${verb}. Tap the name to check the new photos.`,
    );
    setSelected(new Set(changed));
    return true;
  }

  async function reject(reasonCode: RejectionCode, message: string) {
    if (busy || count === 0) return;
    setProblem(null);
    onDeciding?.(checkedPhotos.map((s) => s.user_id));
    try {
      const result = await bulkReject.mutateAsync({
        students: checkedPhotos,
        reason_code: reasonCode,
        reason: message,
      });
      setRejecting(false);
      if (result.rejected_count > 0) {
        toast.show({
          message: `Rejected ${plural(result.rejected_count)}. Each will get an email.`,
          icon: X,
        });
      }
      if (!keepChanged(result.skipped, 'rejected')) onClose();
    } catch (error) {
      setRejecting(false);
      setProblem(getErrorMessage(error));
    }
  }

  async function approve() {
    setProblem(null);
    if (busy || count === 0) return;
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
      if (keepChanged(result.skipped, 'approved')) return;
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

  return (
    <section aria-labelledby="bulk-title" className="flex flex-col gap-4 pb-28 lg:pb-0">
      <div className="flex items-center gap-2">
        <IconButton icon={X} label="Stop selecting" onClick={onClose} className="-ml-2" />
        <h2 id="bulk-title" className="flex-1 text-xl font-bold text-ink">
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
                'flex items-center gap-2 rounded-xl border py-2 pr-2 pl-1 transition-colors',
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
              <IdThumb userId={student.id} />
              <button
                type="button"
                onClick={() => setPreview(student)}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left hover:bg-black/5"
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
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-white px-4 py-3',
          layout === 'mobile'
            ? 'fixed inset-x-0 bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] z-20'
            : 'sticky bottom-0 rounded-xl border',
        )}
      >
        <p className="font-semibold whitespace-nowrap text-ink" aria-live="polite">
          {count} selected
        </p>
        {/* Wraps under the count as one row of two equal buttons when the panel is narrow. */}
        <div className="flex grow justify-end gap-2 *:whitespace-nowrap">
          <Button
            variant="dangerOutline"
            leadingIcon={X}
            disabled={count === 0 || busy}
            onClick={() => setRejecting(true)}
          >
            {count > 0 ? `Reject ${count}…` : 'Reject…'}
          </Button>
          <Button
            variant="success"
            leadingIcon={Check}
            disabled={count === 0 || (busy && !bulk.isPending)}
            loading={bulk.isPending}
            onClick={() => void approve()}
          >
            Approve {plural(count)}
          </Button>
        </div>
      </div>

      {rejecting && (
        <RejectSheet
          studentName={plural(count)}
          count={count}
          submitting={bulkReject.isPending}
          onReject={(code, message) => void reject(code, message)}
          onClose={() => setRejecting(false)}
        />
      )}

      {preview && (
        <IdZoomSheet
          userId={preview.id}
          name={studentName(preview)}
          detail={preview.email}
          initialSide="front"
          onClose={() => setPreview(null)}
        />
      )}
    </section>
  );
}
