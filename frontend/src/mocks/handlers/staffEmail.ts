/**
 * Email problems for Super admins (#81): `GET /admin/email-outbox/summary`, `GET /admin/email-outbox`,
 * `POST /admin/email-outbox/{id}/retry`. Reads need view_audit_log, the retry manage_setup.
 */
import { http, HttpResponse } from 'msw';
import type { EmailOutboxSummary } from '@/lib/api/types';
import { mockNow } from '../clock';
import { db, logAudit } from '../db';
import { api, apiError, checkCsrf, paginate } from '../utils';
import { requireAdmin } from './adminGuard';

const ts = (iso: string) => Date.parse(iso);

export const staffEmailHandlers = [
  http.get(api('/admin/email-outbox/summary'), () => {
    const user = requireAdmin('view_audit_log');
    if (user instanceof Response) return user;
    const now = mockNow().getTime();
    const due = db.emailOutbox.filter(
      (e) => e.status === 'PENDING' && ts(e.next_attempt_at) <= now,
    );
    const oldest = due.map((e) => e.next_attempt_at).sort()[0] ?? null;
    const summary: EmailOutboxSummary = {
      pending: db.emailOutbox.filter((e) => e.status === 'PENDING').length,
      due_now: due.length,
      oldest_due_at: oldest,
      sent_last_24h: db.emailOutbox.filter((e) => e.sent_at && now - ts(e.sent_at) < 86_400_000)
        .length,
      daily_limit: 500,
      failed_last_7_days: db.emailOutbox.filter(
        (e) => e.status === 'FAILED' && now - ts(e.created_at) < 7 * 86_400_000,
      ).length,
      jobs: db.jobRuns,
    };
    return HttpResponse.json(summary);
  }),

  http.get(api('/admin/email-outbox'), ({ request }) => {
    const user = requireAdmin('view_audit_log');
    if (user instanceof Response) return user;
    const p = new URL(request.url).searchParams;
    const status = p.get('status');
    const rows = db.emailOutbox
      .filter((e) => !status || e.status === status)
      .sort((a, b) => ts(b.created_at) - ts(a.created_at));
    const page = Math.max(1, Number(p.get('page') ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(p.get('page_size') ?? 25)));
    return HttpResponse.json(paginate(rows, page, pageSize));
  }),

  http.post(api('/admin/email-outbox/:id/retry'), ({ request, params }) => {
    const csrf = checkCsrf(request);
    if (csrf) return csrf;
    const user = requireAdmin('manage_setup');
    if (user instanceof Response) return user;
    const row = db.emailOutbox.find((e) => e.id === params.id);
    if (!row) return apiError(404, 'NOT_FOUND', 'We could not find that email.');
    // Like the API: only a FAILED email changes; anything else comes back as it was.
    if (row.status === 'FAILED') {
      const before = { status: row.status, attempts: row.attempts };
      row.status = 'PENDING';
      row.attempts = 0;
      row.last_error_summary = null;
      row.next_attempt_at = mockNow().toISOString();
      // The API audits a retry (app/services/email_outbox_admin.py, audit_summaries.py).
      const actor = user.full_name ?? user.email;
      logAudit({
        actor_id: user.id,
        actor_name: actor,
        actor_email: user.email,
        actor_role: user.role,
        action_type: 'EMAIL_RETRIED',
        target_type: 'email_outbox',
        target_id: row.id,
        target_label: `email_outbox ${row.id}`,
        summary: `${actor} retried a failed email`,
        details: {
          before,
          after: { status: row.status, attempts: row.attempts },
          template: row.template,
        },
        created_at: mockNow().toISOString(),
      });
    }
    return HttpResponse.json(row);
  }),
];
