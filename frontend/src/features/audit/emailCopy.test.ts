import { describe, expect, it } from 'vitest';
import type { EmailOutboxSummary } from '@/lib/api/types';
import { delayedText, emailProblems, failedText, jobLine, jobName } from './emailCopy';

const NOW = Date.parse('2026-12-11T14:20:00+05:30');
const base: EmailOutboxSummary = {
  pending: 0,
  due_now: 0,
  oldest_due_at: null,
  sent_last_24h: 0,
  daily_limit: 500,
  failed_last_7_days: 0,
  jobs: [],
};
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

describe('emailProblems', () => {
  it('shows nothing when no email failed and none waits long', () => {
    expect(emailProblems(base, NOW)).toBeNull();
    expect(emailProblems({ ...base, oldest_due_at: minsAgo(15) }, NOW)).toBeNull();
  });

  it('shows failures, and a delay only past 15 minutes', () => {
    expect(emailProblems({ ...base, failed_last_7_days: 3 }, NOW)).toEqual({
      failed: 3,
      delayedMins: null,
    });
    expect(emailProblems({ ...base, oldest_due_at: minsAgo(40) }, NOW)).toEqual({
      failed: 0,
      delayedMins: 40,
    });
  });

  it('words the banner', () => {
    expect(failedText(1)).toBe("1 email couldn't be sent");
    expect(failedText(3)).toBe("3 emails couldn't be sent");
    expect(delayedText(40)).toBe('Emails are delayed — the oldest has waited 40 minutes');
  });
});

describe('jobLine', () => {
  const job = {
    job_name: 'expire_verifications',
    last_run_date: '2026-12-11',
    status: 'SUCCEEDED',
    finished_at: '2026-12-11T00:05:00+05:30',
    stats: null,
  };
  it('says when a job ran, or that it failed', () => {
    expect(jobLine(job, NOW)).toBe('ID expiry check ran today at 12:05 AM');
    expect(jobLine({ ...job, status: 'FAILED' }, NOW)).toBe(
      'ID expiry check failed today at 12:05 AM',
    );
  });

  it('writes older runs as "on Wed 9 Dec" (never lower-cased), a stuck run, and unknown jobs', () => {
    expect(
      jobLine(
        { ...job, last_run_date: '2026-12-09', finished_at: '2026-12-09T00:06:00+05:30' },
        NOW,
      ),
    ).toBe('ID expiry check ran on Wed 9 Dec at 12:06 AM');
    expect(jobLine({ ...job, finished_at: '2026-12-10T00:06:00+05:30' }, NOW)).toBe(
      'ID expiry check ran yesterday at 12:06 AM',
    );
    expect(jobLine({ ...job, status: 'RUNNING', finished_at: null }, NOW)).toBe(
      'ID expiry check started today and has not finished',
    );
    expect(jobLine({ ...job, job_name: 'brand_new_job' }, NOW)).toBe(
      'Brand new job ran today at 12:05 AM',
    );
  });
});

describe('jobName', () => {
  it('names every daily job the worker runs in words (backend/app/worker/jobs.py)', () => {
    expect(jobName('expire_verifications')).toBe('ID expiry check');
    expect(jobName('send_expiry_reminders')).toBe('ID expiry reminders');
    expect(jobName('sweep_orphan_id_cards')).toBe('ID photo clean-up');
    expect(jobName('purge_old_outbox_rows')).toBe('Old email clean-up');
    // #151 (ADR-011): deletes personal data 6 months after access ended.
    expect(jobName('purge_expired_personal_data')).toBe('Old personal data deletion');
  });
});
