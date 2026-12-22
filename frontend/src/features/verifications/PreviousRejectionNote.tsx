import { History } from 'lucide-react';
import type { AdminStudent } from '@/lib/api/types';
import { formatShortDate } from '@/lib/time';

/**
 * G16: a student who re-applied after a rejection or stopped access — the earlier reason, who
 * gave it and when, read-only, so the approver can check it was fixed.
 */
export function PreviousRejectionNote({ student }: { student: AdminStudent }) {
  const previous = student.previous_rejection;
  if (!previous?.message.trim()) return null;
  const who = previous.rejected_by?.full_name;
  const when = previous.rejected_at ? formatShortDate(previous.rejected_at) : null;
  const by = [who, when].filter(Boolean).join(', ');
  return (
    <p className="flex items-start gap-3 rounded-au border border-amber-line bg-amber-tint px-4 py-3 text-[0.9375rem] text-ink">
      <History
        aria-hidden="true"
        size={20}
        strokeWidth={2}
        className="mt-0.5 shrink-0 text-amber"
      />
      <span>{`Last time: “${previous.message}”${by ? ` (${by})` : ''}`}</span>
    </p>
  );
}
