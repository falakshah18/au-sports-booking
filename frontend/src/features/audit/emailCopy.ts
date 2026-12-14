import { dayLabel } from '@/features/history/dates';
import { formatTime } from '@/lib/time';
import type { EmailOutboxSummary, EmailTemplate, JobRunSummary } from '@/lib/api/types';

/** The queue is "delayed" when the oldest due email has waited longer than this. */
export const DELAY_THRESHOLD_MINS = 15;

export const TEMPLATE_LABELS: Record<EmailTemplate, string> = {
  VERIFICATION_APPROVED: 'ID approved',
  VERIFICATION_REVOKED: 'ID not accepted',
  VERIFICATION_EXPIRING: 'ID check ending soon',
  BOOKING_CANCELLED_BY_ADMIN: 'Booking cancelled',
};

const JOB_LABELS: Record<string, string> = {
  expire_verifications: 'ID expiry check',
  send_expiry_reminders: 'ID expiry reminders',
  sweep_orphan_id_cards: 'ID photo clean-up',
  purge_old_outbox_rows: 'Old email clean-up',
};

export function templateLabel(template: string): string {
  return TEMPLATE_LABELS[template as EmailTemplate] ?? 'Email';
}

/** What to warn about, from the summary (`null` = nothing to show). Pure so it can be tested. */
export function emailProblems(
  summary: EmailOutboxSummary,
  nowMs: number,
): { failed: number; delayedMins: number | null } | null {
  const failed = summary.failed_last_7_days;
  const waited = summary.oldest_due_at
    ? Math.floor((nowMs - Date.parse(summary.oldest_due_at)) / 60_000)
    : 0;
  const delayedMins = waited > DELAY_THRESHOLD_MINS ? waited : null;
  return failed > 0 || delayedMins !== null ? { failed, delayedMins } : null;
}

export const failedText = (n: number) =>
  `${n} ${n === 1 ? "email couldn't" : "emails couldn't"} be sent`;

export const delayedText = (mins: number) =>
  `Emails are delayed — the oldest has waited ${mins} minutes`;

/** "ID expiry check ran today at 12:05 AM" (or "failed" when the run failed). */
export function jobLine(job: JobRunSummary, nowMs: number): string {
  const name = JOB_LABELS[job.job_name] ?? job.job_name.replace(/_/g, ' ');
  if (!job.finished_at) return `${name} is running`;
  const when = `${dayLabel(job.finished_at, nowMs).toLowerCase()} at ${formatTime(job.finished_at)}`;
  return job.status === 'FAILED' ? `${name} failed ${when}` : `${name} ran ${when}`;
}
