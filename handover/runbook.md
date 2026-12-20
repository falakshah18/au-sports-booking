# Runbook

What to do when something needs doing or goes wrong. Each entry says where the detail lives; this page does not repeat it.

Production: https://sportsbooking-ahduni.web.app. Google Cloud project `sportsbooking-ahduni`, region `asia-south1`.

## Is it up?

1. Open `/api/v1/health`. It should answer 200 with the database reported ok.
2. Open the site. The sign-in page should load. "We couldn't reach the server" means the API or the proxy is down.
3. Cloud Console > Cloud Run > `api` > Logs. One JSON line per request.
4. The wake-up job: `gcloud scheduler jobs describe worker-tick --location asia-south1` shows `lastAttemptTime` and no error. The api log shows `POST /api/v1/internal/tick` with 200 every minute. A 403 means `TICK_CALLER_EMAIL` or the audience does not match the job.

## The API is down with "Billing disabled"

This happened on 20 Dec 2026 (issue #310). A spend cap that Firebase generates for Cloud Run (₹100 a month) paused the service when spend reached ₹101. Billing > Budgets and caps: raise or remove the cap. The ₹500 budget alert is alerts only and stops nothing.

## Release

Merging to `main` deploys by itself once every check for that commit has passed. How it works, the one-time setup and how to switch it off: [docs/07-operations/ci-cd.md](../docs/07-operations/ci-cd.md). By hand: `./deploy/gcp/deploy.sh` ([deploy/gcp/README.md](../deploy/gcp/README.md)).

After a release: sign-in page loads, `/api/v1/health` answers 200, and the health response sends `Cache-Control: no-store`.

## Roll back

[docs/07-operations/ci-cd.md#roll-back](../docs/07-operations/ci-cd.md#roll-back). Roll the api and the site back together, and stop the next push undoing it.

## Database

| Task | Where |
|---|---|
| Restore from a backup | Operations table in [deploy/gcp/README.md](../deploy/gcp/README.md). Restoring loses later bookings |
| Migrations | Run by the Cloud Run job `migrate` on every deploy (`alembic upgrade head`, then the seed). A deploy never downgrades |
| Retention and deletion of ID photos | [ADR-011](../docs/05-decisions/ADR-011-data-retention.md), [docs/07-operations/privacy-and-data.md](../docs/07-operations/privacy-and-data.md) |

## Sign everyone out, rotate secrets

Commands are in the Operations table of [deploy/gcp/README.md](../deploy/gcp/README.md): new `jwt-secret` version, or a new `smtp-password` version followed by a backend redeploy.

## Email is not arriving

Sending uses a mailbox set in `SMTP_USERNAME` and `SMTP_FROM`, with its app password in the secret `smtp-password` ([issue #297](https://github.com/falakshah18/au-sports-booking/issues/297)). Send a test: run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job with the api image. Failed sends are logged with the error class. Daily limit: `EMAIL_DAILY_LIMIT`.

## Add or change sports, courts, rules, staff

Done in the app by a Super admin: More > Sports & courts, Booking rules, Rules & regulations. See [docs/01-product/personas.md](../docs/01-product/personas.md) for what each role can do. The Super admin list is the deploy setting `SUPER_ADMIN_EMAILS`; changing it needs a deploy.

## Cost

About $10 a month at the time of ADR-016, mostly Cloud SQL ([ADR-016](../docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)). Not verified against a real bill.

## Who to call

Fill in at handover:

| Need | Name | Contact |
|---|---|---|
| Google Cloud project owner | | |
| Billing account holder | | |
| Sending mailbox owner | | |
| Sports office contact | | |
| GitHub repository owner | | |
