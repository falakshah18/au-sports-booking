# Runbook

What to do when something needs doing or goes wrong. Each entry says where the detail lives; this page does not repeat it.

Production: https://sportsbooking-ahduni.web.app. Google Cloud project `sportsbooking-ahduni`, region `asia-south1`.

## Is it up?

1. Open `/api/v1/health`. It should answer 200 with the database reported ok.
2. Open the site. The sign-in page should load. "We couldn't reach the server" means the API or the proxy is down; "You're offline" means the device itself has no connection (23 Dec 2026).
3. Cloud Console > Cloud Run > `api` > Logs. One JSON line per request.
4. The wake-up job: `gcloud scheduler jobs describe worker-tick --location asia-south1` shows `lastAttemptTime` and no error. The api log shows `POST /api/v1/internal/tick` with 200 every minute. A 403 means `TICK_CALLER_EMAIL` or the audience does not match the job.
5. Cloud Monitoring > Uptime checks: `api-health` checks `/api/v1/health` (path corrected on 23 Dec 2026; before that it checked the app page and could not fail).

## The API is down with "Billing disabled"

This happened on 20 Dec 2026 (issue #310). A spend cap that Firebase generates for Cloud Run (₹100 a month) paused the service when spend reached ₹101. Billing > Budgets and caps: raise or remove the cap. It was lifted for December 2026 only, and a normal teaching month uses about ₹100–130 of Cloud Run before the free tier, so raise or remove it before 1 Jan 2027 (open item 52). The ₹500 budget alert is alerts only and stops nothing; the cost model advises about ₹1,500.

## Release

Merging to `main` deploys by itself once every check for that commit has passed. How it works, the one-time setup and how to switch it off: [docs/07-operations/ci-cd.md](../docs/07-operations/ci-cd.md). By hand: `./deploy/gcp/deploy.sh` ([deploy/gcp/README.md](../deploy/gcp/README.md)).

An emergency deploy that does not wait for the tests (Run workflow with "Skip the wait for tests") works only for the repository owner and the logins in `.github/scripts/skip-gate-users.txt`, needs a typed reason, and is recorded on the run ([ci-cd.md → Run a deploy by hand](../docs/07-operations/ci-cd.md#run-a-deploy-by-hand)). Add required reviewers to the `production` environment and tick "Prevent self-review", so no deploy goes out on one person's say (without that box, whoever started a run can approve it).

A `deploy` run that failed with "Nothing deployed: … is no longer the head of main" needs nothing: a newer commit landed, and that commit's own deploy run deploys `main` once its tests pass (up to 40 minutes, then the approval), so the newest commit is often not live yet. Do not start a manual run while that run is still going; two deploy runs replace each other and one shows cancelled. Start a manual run (Actions > deploy > Run workflow, branch `main`) only if the newest commit's own deploy run ended cancelled, or its gate gave up waiting ("Gave up after 40 minutes"; start it once the runs that gate named have finished; if it named `E2E` or `security` as not started, push a commit instead) ([ci-cd.md → Limits](../docs/07-operations/ci-cd.md#how-the-deploy-gate-works)). If its gate failed for another reason, fix what the error names.

If the gate fails on an earlier commit's run ("… on the earlier commit …": `backend`, `Frontend`, `backend-soak` or `deploy-tools` failed there, and later commits that did not touch their paths ship that code), fix it with a push that touches those paths, or re-run that failed run if it was a flake and then start a manual run. If it names a turned-off `E2E` or `security`, turn it back on and push a commit (a manual run cannot start them; the same goes for a gate that gave up waiting for them). If it names another turned-off workflow, turn it back on and start a manual run; if the gate then says a change should have started it, push a commit that changes one of that workflow's paths (pushing a change outside them does not run it). The same goes for a missing run (deleted, or skipped by GitHub). If it names a merge commit, a push GitHub skipped or a secrets scan of an earlier commit, follow the line the gate prints below the error: a re-run of a cancelled `security` run, or a manual `security` run for the full-history scan, then a manual deploy run.

After a release: sign-in page loads, `/api/v1/health` answers 200, and the health response sends `Cache-Control: no-store`. For a wider check, run the read-only live suite from `frontend/`: `pnpm exec playwright test -c playwright.live.config.ts` (add `--workers=1` on a slow machine; [testing-strategy.md](../docs/04-engineering/testing-strategy.md#live-cross-browser-suite-frontende2e-live-22-dec-2026)).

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

About ₹1,050 a month before GST (USD 11.36 at Mumbai list prices), almost all of it Cloud SQL; use adds ₹10–80 a month. Measured and priced on 22 Dec 2026 in the [cost model](../docs/07-operations/cost-model.md) ([PDF](../docs/07-operations/cost-model.pdf)), which also lists the billing clean-up still to do (open item 52). Not yet checked against a real bill.

## Who to call

Fill in at handover:

| Need | Name | Contact |
|---|---|---|
| Google Cloud project owner | | |
| Billing account holder | | |
| Sending mailbox owner | | |
| Sports office contact | | |
| GitHub repository owner | | |
