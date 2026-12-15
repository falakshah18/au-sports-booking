import { dayLabel } from '@/features/history/dates';
import { formatDate, formatTime } from '@/lib/time';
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
  purge_expired_personal_data: 'Old personal data deletion',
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

/** "today" / "yesterday" / "on Wed 9 Dec" for a run's day. */
function onDay(value: string, nowMs: number): string {
  const day = dayLabel(value, nowMs);
  return day === formatDate(value) ? `on ${day}` : day.toLowerCase();
}

export function jobName(jobName: string): string {
  if (JOB_LABELS[jobName]) return JOB_LABELS[jobName];
  const words = jobName.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * "ID expiry check ran today at 12:05 AM", "… ran on Wed 9 Dec at 12:06 AM", "… failed today at
 * 12:01 AM", "… started today and has not finished".
 */
export function jobLine(job: JobRunSummary, nowMs: number): string {
  const name = jobName(job.job_name);
  if (!job.finished_at)
    return `${name} started ${onDay(job.last_run_date, nowMs)} and has not finished`;
  const when = `${onDay(job.finished_at, nowMs)} at ${formatTime(job.finished_at)}`;
  return job.status === 'FAILED' ? `${name} failed ${when}` : `${name} ran ${when}`;
}
