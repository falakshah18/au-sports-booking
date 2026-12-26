# Deploying to Firebase (Hosting + Cloud Run + Cloud SQL)

Architecture and its trade-offs are in [ADR-013](../../docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md) and [ADR-016](../../docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md). Tracking issue: [#296](https://github.com/falakshah18/au-sports-booking/issues/296). Deploying from GitHub on every push to `main` (the one-time setup, the test gate, rollback): [docs/07-operations/ci-cd.md](../../docs/07-operations/ci-cd.md).

## What a deploy sets up

This is what `deploy.sh` and `setup.sh` create, read from the scripts and `config.env`. The live project was last checked by hand on 18 Dec 2026, before ADR-016 was deployed. Anything marked "as set by deploy.sh" has not been checked against the live project since: not verified, needs gcloud access.

| Piece | Value |
|---|---|
| Site | https://sportsbooking-ahduni.web.app (also `.firebaseapp.com`) |
| api | Cloud Run service `api`, asia-south1, 1 CPU, 1 GiB, max 2 instances (`API_MAX_INSTANCES`), **min 0** (`API_MIN_INSTANCES`): as set by deploy.sh |
| background work | No worker pool. Cloud Scheduler job `worker-tick` (every minute, time zone Asia/Kolkata, signs in as `sports-scheduler`) calls `POST /api/v1/internal/tick`; the api sends the due emails and runs the daily jobs in that request: as set by deploy.sh. `deploy.sh` deletes the old Cloud Run worker pool `worker` if it still exists |
| migrations | Cloud Run job `migrate` (runs as `sports-migrate`, executed on every deploy) |
| database | Cloud SQL `sports-db`, PostgreSQL 16, `db-f1-micro` (`SQL_TIER`) |
| ID photos | bucket `sportsbooking-ahduni-id-cards` (private, mounted at `/data/id-cards`) |
| secrets | `database-url`, `migration-database-url`, `jwt-secret`, `smtp-password` (Secret Manager) |
| images | Artifact Registry `sports`, newest 2 kept (`AR_KEEP_IMAGES`) |
| proxy hops | `TRUSTED_PROXY_HOPS=2` (on 18 Dec 2026 the logged client IPs were real addresses) |

The compose stack in the repository root (`docker compose up`) is for development and tests only; production does not use nginx or the compose `worker` service (Hosting and Cloud Run replace nginx, the scheduler job replaces `worker`).

The Super admin and the email sender are interim (a developer's account and mailbox). How to replace them: [LAUNCH_CHECKLIST.md](../../docs/LAUNCH_CHECKLIST.md#status-18-dec-2026).

## Once

1. Upgrade the project `sportsbooking-ahduni` to **Blaze** (Firebase console > Usage and billing).
2. Install `gcloud`, `firebase-tools`, `pnpm`, `psql` 15+, `cloud-sql-proxy` and `openssl`, then sign in with `gcloud auth login` (as a project Owner) and `firebase login`. On Windows, run the scripts from Git Bash.
3. `./deploy/gcp/setup.sh` enables the APIs and creates Artifact Registry, Cloud SQL (with roles and backups), the private ID card bucket, the runtime service account (the api: its database URL, `JWT_SECRET` and the SMTP password), a separate migration service account (the migrate job only: the only identity that can read the owner role's `migration-database-url`, so a compromised api cannot get DDL rights from Secret Manager) and the generated secrets. It is safe to run again; on a project set up before 19 Dec 2026 it also removes the runtime account's old access to `migration-database-url`. It also sets the `_Default` log bucket to 30-day retention and adds the `_Default` sink exclusion `exclude-search-terms`, so Cloud Run request-log entries for staff searches (`?q=`) are not stored (F-17, [#313](https://github.com/falakshah18/au-sports-booking/issues/313)).
4. The mailbox owner adds the SMTP app password ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)), then runs `setup.sh` again so the runtime account can read it:
   `printf '%s' '<app password>' | gcloud secrets create smtp-password --data-file=-`
5. Create the OAuth web client in the GCP console (APIs & Services > Credentials):
   - type **Web application**;
   - authorised JavaScript origins `https://sportsbooking-ahduni.web.app` and `https://sportsbooking-ahduni.firebaseapp.com`;
   - consent screen **External**, with the app name and the support email, then **Publish app** (while it is in Testing, only listed test users can sign in).
6. `cp deploy/gcp/production.env.example deploy/gcp/production.env` and fill it in (client ID, Super admins, sender, privacy grievance contact). `SUPER_ADMIN_EMAILS` takes `@ahduni.edu.in` addresses and, since 19 Dec 2026, personal `@gmail.com` addresses that may sign in as Super admins only (the owner wants up to four for now; any other domain stops the API at startup unless it is added to the optional `SUPER_ADMIN_PERSONAL_DOMAINS`, default `gmail.com`, which `deploy.sh` passes to Cloud Run only when set: open item 37, "we can add it on Firebase", so no code change is needed; [ADR-017](../../docs/05-decisions/ADR-017-staff-book-and-personal-super-admin.md)). Taking a Gmail out of the list and redeploying locks it out at its next request. The file is git-ignored. `deploy.sh` refuses to run without `GOOGLE_CLIENT_ID`, `SUPER_ADMIN_EMAILS` and one plain address in `PRIVACY_CONTACT_EMAIL` (#103: the api needs it in production, and the SPA is built with it for `/privacy`).

## Every release

Pushing to `main` deploys by itself once the GitHub setup in [ci-cd.md](../../docs/07-operations/ci-cd.md) is done (`.github/workflows/deploy.yml`, after every test and scan has passed; it runs the script below). By hand:

```bash
./deploy/gcp/deploy.sh                 # image, migrations, api, scheduler job, hosting, smoke test
./deploy/gcp/deploy.sh --only hosting  # SPA only
./deploy/gcp/deploy.sh --only backend  # image, migrations, api, scheduler job
```

On Windows, run it from Git Bash as before: `deploy.sh` stops Git Bash from rewriting the `VITE_*` values (on 20 Dec 2026 a build turned `/api/v1` into `C:/Program Files/Git/api/v1` and the live site could not reach the API), and `pnpm check:dist` now refuses a bundle whose API base is not a path on the site. After a hosting deploy, open the site and check the sign-in page loads, not "We couldn't reach the server".

After the first deploy, and after any change to Hosting or Cloud Run, run `./deploy/gcp/deploy.sh --print-forwarded-for`. It sends one request through Hosting and prints the api's access log line for it: `client_ip` must be your own public IP and `edge_ip` a Google address (Hosting's). If `client_ip` is a Google address and `edge_ip` is empty, `X-Forwarded-For` no longer has the two entries `TRUSTED_PROXY_HOPS=2` expects, and every user shares one rate-limit key: set `TRUSTED_PROXY_HOPS` in `config.env` to the new number of entries and deploy again. (Before 25 Dec 2026 this command asked for `/api/v1/health`, which production does not log, so its `client_ip` column was always empty.)

## First run: check the real sports and courts

The production seed (`python -m app.seed`, run by the `migrate` job on every deploy) creates the booking rules and, **only while the database has no sports at all**, AU's real sports and courts (open item 21, answered 19 Dec 2026): Badminton 5 courts, Squash 2, Table Tennis 2 ("Table 1", "Table 2"), Futsal 1, Football 1 ("Ground 1"), Basketball 1, Tennis / Pickleball 2 (lawn tennis and pickleball share the same 2 courts, open item 33), Cricket 2 nets ("Net 1", "Net 2") and Volleyball 2, each court booked whole by one student. A database where a Super admin already added any sport gets nothing from it; a later deploy never changes the Super admin's Sports & courts. After the first deploy:

1. Sign in at `https://sportsbooking-ahduni.web.app` with an address from `SUPER_ADMIN_EMAILS`.
2. Open More > **Sports & courts** (`/admin/sports`; Super admins only, an Admin does not see it) and check the list. **Add a sport** adds another one: give the name and the number of courts (1 to 20); its courts are named "Court 1" to "Court N".
3. Later changes (more or fewer courts, rename, close or reopen a sport) are made on the same page. Retiring courts or closing a sport cancels their future bookings and emails each student once; the page shows how many first.
4. Check Booking rules (opening hours, daily limit) and Rules & regulations (the real terms text, [open item 20](../../docs/06-open-items.md)) before students sign in.

## Release note: deploying the 18 Dec 2026 decisions over an earlier version

Only needed when a database already exists (a first deploy has nothing to migrate).

- **Rules text.** The built-in terms text and its version (`2026-12-19`: the sports rules, no alumni sentence) apply only while `terms_versions` has no published row. If a Super admin already published a version on Rules & regulations, students keep seeing that text, and an older one may still say "accept again each time your ID is approved", start with the alumni sentence and lack the sports rules. Before or right after the deploy, a Super admin opens Rules & regulations and publishes the text again without those sentences (publishing a new version also asks everyone to agree again, which is intended).
- **Everyone agrees again.** Migration 0025 cleared every stored terms acceptance (`terms_accepted_at`, `terms_version`). Every student who is waiting at deploy time must therefore agree on `/terms` (they keep their photos and their place in the queue) before they can be approved: approving one student is refused with "This student hasn't agreed to the terms and conditions yet...", and Select several / Approve N leaves those students out and says how many (skip reason `INCOMPLETE`). (Rules published later never hold up an approval: open item 23, 19 Dec 2026. Only these students, who have no acceptance on file at all, wait.) Tell the front desk to expect a few extra clicks on the first day.
- **Approved students** are sent to `/terms` once before their next booking, for the same reason.
- [Open item 30](../../docs/06-open-items.md) tracks this until it is done.

## Release note: the privacy notice agreement (22 Dec 2026, migration 0028)

Product owner, 22 Dec 2026 ([ADR-019](../../docs/05-decisions/ADR-019-privacy-notice-in-app.md), amended): every time the terms or the privacy notice change, students and staff who book agree again on `/terms` (one tick for both).

- **Everyone agrees once after this deploy.** Migration 0028 adds `users.privacy_accepted_at` and `users.privacy_version`, empty for every existing row, so at their next visit every student and every staff member who books is sent to `/terms` once and cannot book or send photos until they tick. Approving students and renewing them at the desk are not held up. Tell the front desk.
- **Later publications ask everyone again.** Each time a Super admin publishes a changed notice on Privacy notice (`/admin/privacy`), or new rules on Rules & regulations, everyone agrees again before their next booking. Publishing the same text as the published version publishes nothing and asks nobody. Before the first publication the editor keeps Publish off until the built-in notice is edited ("Edit the notice to publish it as the first version.", open item 56), because a first version asks everyone again, even with the built-in text. A developer's edit of the built-in notice (`defaultNotice.ts`) asks nobody either; only a publication does.
- **Order.** The migrate job runs 0028 before the api is updated. A new SPA against the old api still works (it sends no privacy version when `/me` has none). An SPA cached from before the deploy gets `422` when a student ticks the box, until they tap the "Reload" update toast ([ADR-015](../../docs/05-decisions/ADR-015-installable-app-service-worker.md)).
- **Database restore.** If `privacy_versions` comes back empty, the current notice is the built-in one again and everyone who agreed to a published version is asked again.

## Operations

| Task | How |
|---|---|
| Roll back the api | `gcloud run services update-traffic api --region asia-south1 --to-revisions <previous>=100` |
| Roll back the SPA | Firebase console > Hosting > release history > Roll back |
| Restore the database | `gcloud sql backups list --instance sports-db`, then `gcloud sql backups restore <id> --restore-instance sports-db` (or a point-in-time clone with `gcloud sql instances clone ... --point-in-time`) |
| Sign everyone out | Add a new `jwt-secret` version, then `gcloud run services update api --region asia-south1 --update-secrets JWT_SECRET=jwt-secret:latest` |
| Rotate the SMTP password | Add a new `smtp-password` version, then redeploy the backend |
| Logs | Cloud Console > Cloud Run > api > Logs (JSON lines, one per request), and Cloud Scheduler > `worker-tick` for the wake-up calls |
| Test email | Run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job, with the api image, settings and secrets ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)) |
| Handover | Add AU's owners in IAM and Firebase, move billing to AU's account, then remove developer access |

## Cost (ADR-016)

Nothing is billed by the second while nobody uses the app, apart from Cloud SQL. Measured and priced on 22 Dec 2026: about ₹1,050 a month before GST (USD 11.36 at Mumbai list prices), almost all of it Cloud SQL; use adds ₹10–80 a month (it was about $48–55 with the worker pool and a warm `api` instance). Month-by-month figures for 2027, scenarios and the optimisations: [cost model](../../docs/07-operations/cost-model.md) ([PDF](../../docs/07-operations/cost-model.pdf)). The decision is [ADR-016](../../docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md).

- **No worker pool.** Cloud Scheduler job `worker-tick` (service account `sports-scheduler`) calls `POST /api/v1/internal/tick` every minute. The api sends the due emails and runs the daily jobs during that request. The first deploy after this change creates the job, runs it once, then deletes the old worker pool.
- **`api` min 0** (`API_MIN_INSTANCES` in `config.env`). The wake-ups keep one instance warm at no cost, because request-based Cloud Run bills only while a request runs.
- **Artifact Registry** keeps the newest 2 images (`AR_KEEP_IMAGES`).
- **Re-run `setup.sh` once** before that deploy: it enables Cloud Scheduler, creates `sports-scheduler` and sets the image cleanup policy. It creates nothing twice.
- **Check it works:** `gcloud scheduler jobs describe worker-tick --location asia-south1` shows `lastAttemptTime` and a `status` with no error; the api log has a `POST /api/v1/internal/tick` with `200` every minute. A `403` there means `TICK_CALLER_EMAIL` or the audience does not match the job.
- **After the deploy:** `curl -sI https://sportsbooking-ahduni.web.app/api/v1/health` shows `Cache-Control: no-store` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, and `curl -s -o /dev/null -w '%{http_code}' https://sportsbooking-ahduni.web.app/assets/missing.js` answers `404`.
- **Budget alert:** in the console, Billing > Budgets & alerts, a budget alert exists (₹500 a month, alerts only, at 50%, 90% and 100%, set on 20 Dec 2026, issue #310). Also check Billing > Budgets and caps for a "Generated spend cap (Firebase Console)": on 20 Dec 2026 a ₹100 cap on Cloud Run paused the api ("Billing disabled") when spend reached ₹101. Raise or remove such a cap before 1 Jan 2027: it was lifted for December 2026 only, and normal use in a teaching month counts about ₹100–130 of Cloud Run before the free tier. The ₹500 budget is below the ₹1,050 floor, so raise it to about ₹1,500.

## Security hardening in `setup.sh` (cloud audit, 19 Dec 2026)

Re-running `setup.sh` applies these to the live project; it creates nothing twice. Run it outside booking hours.

- **Migrations run as their own account, `sports-migrate`.** Only it can read `migration-database-url`, the database owner's login. The api's `sports-runtime` loses that access, so code running in the api can never alter the schema.
- **Cloud SQL:** encrypted connections only (`--ssl-mode ENCRYPTED_ONLY`), and only through the Cloud SQL connectors (`--connector-enforcement REQUIRED`), so the public IP never accepts a plain password login. Also passwords of at least 16 characters that don't contain the user name, and maintenance on Sunday at 02:30 IST.
- **ID card bucket (#363):** Google lets every project Viewer and Editor read a new bucket. Those four default grants are removed, and the script stops if one is left.
- **Cloud Build's source bucket** gets uniform access, public access prevention, and old source tarballs are deleted after 30 days.
- **Request-log privacy (F-17, #313):** the `_Default` log bucket keeps logs for 30 days, and the `_Default` sink excludes Cloud Run request-log entries whose URL has a `q=` parameter (the staff searches), so a student's name or email is not stored there. The exclusion applies to new entries only and to the project's `_Default` sink, not to organization or folder sinks.

Left to a person with the right access (not scripted):

- Trim project Owners and Editors to the people who need them. An Editor can still read the ID photos by acting as `sports-runtime` (it can create a key for that account), and the app logs no view. The GitHub deploy account can deploy code that runs as `sports-runtime`, so treat write access to `main` as access to the photos.
- Remove `roles/editor` from the default compute service account.
- Set a budget alert and an uptime check. The uptime check's path must be `/api/v1/health` (the live check `api-health` uses it since 23 Dec 2026); create or edit it with `MSYS_NO_PATHCONV=1` in Git Bash, which otherwise rewrites the path to `C:/...` and the check then always passes on the app page.
- Destroy (not just disable) old secret versions once `latest` works: disabled versions are still billed, and only 6 versions are free. On 22 Dec 2026 two disabled versions were left (`database-url` v1, `smtp-password` v1).
- Delete the leftover Cloud Run job `worker` (a stop-gap of 20 Dec 2026; nothing in the repository creates or uses it).
- These and the spend cap above are open item 52 ([open items](../../docs/06-open-items.md), [cost model](../../docs/07-operations/cost-model.md#8-optimisation-ranked)).
- Check the OAuth consent screen is **Published**.

**Direct `run.app` URL:** the api must stay public for Hosting, so a caller can skip Hosting. Since 25 Dec 2026 (LP-01), with `TRUSTED_PROXY_HOPS=2` the api takes the left `X-Forwarded-For` entry only when there are exactly two (Hosting replaces the browser's header and Cloud Run appends one), and otherwise the right-most, which Cloud Run's front end writes and no caller can: a direct call with no header, or with two or more forged entries, is counted by its own address. **Residual risk:** a direct caller who forges exactly one entry looks exactly like Hosting, so it still chooses the IP the per-IP limits (refused sign-ins, link previews) see, including another client's address. Every header can be forged, so only Cloud Armor or an external load balancer in front of Cloud Run (so this URL can be closed) removes it: a monthly cost and an owner decision ([ADR-013](../../docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md)). There is deliberately no counter on Hosting's own address, which many users share; the access log shows the address Cloud Run saw as `edge_ip`. Sign-in is also limited per email, and everything after sign-in per account. The reasoning is in [security.md](../../docs/04-engineering/security.md) ("Rate limiting & reverse proxy").
