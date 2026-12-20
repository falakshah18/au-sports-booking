# Deploying to Firebase (Hosting + Cloud Run + Cloud SQL)

Architecture and its trade-offs are in [ADR-013](../../docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md). Tracking issue: [#296](https://github.com/falakshah18/au-sports-booking/issues/296).

## Current deployment (18 Dec 2026)

| Piece | Value |
|---|---|
| Site | https://sportsbooking-ahduni.web.app (also `.firebaseapp.com`) |
| api | Cloud Run service `api`, asia-south1, min 1 / max 2 instances (*min 0 from the next deploy*) |
| worker | Cloud Run worker pool `worker`, 1 instance (*replaced on the next deploy by the Cloud Scheduler job `worker-tick`, which calls `POST /api/v1/internal/tick` once a minute*) |
| migrations | Cloud Run job `migrate` |
| database | Cloud SQL `sports-db`, PostgreSQL 16, db-f1-micro |
| ID photos | bucket `sportsbooking-ahduni-id-cards` (private, mounted at `/data/id-cards`) |
| secrets | `database-url`, `migration-database-url`, `jwt-secret`, `smtp-password` |
| proxy hops | `TRUSTED_PROXY_HOPS=2` (logged client IPs are real addresses) |

The Super admin and the email sender are interim (a developer's account and mailbox). How to replace them: [LAUNCH_CHECKLIST.md](../../docs/LAUNCH_CHECKLIST.md#status-18-dec-2026).

## Once

1. Upgrade the project `sportsbooking-ahduni` to **Blaze** (Firebase console > Usage and billing).
2. Install `gcloud`, `firebase-tools`, `pnpm`, `psql` 15+, `cloud-sql-proxy` and `openssl`, then sign in with `gcloud auth login` (as a project Owner) and `firebase login`. On Windows, run the scripts from Git Bash.
3. `./deploy/gcp/setup.sh` enables the APIs and creates Artifact Registry, Cloud SQL (with roles and backups), the private ID card bucket, the runtime service account (the api: its database URL, `JWT_SECRET` and the SMTP password), a separate migration service account (the migrate job only: the only identity that can read the owner role's `migration-database-url`, so a compromised api cannot get DDL rights from Secret Manager) and the generated secrets. It is safe to run again; on a project set up before 19 Dec 2026 it also removes the runtime account's old access to `migration-database-url`.
4. The mailbox owner adds the SMTP app password ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)), then runs `setup.sh` again so the runtime account can read it:
   `printf '%s' '<app password>' | gcloud secrets create smtp-password --data-file=-`
5. Create the OAuth web client in the GCP console (APIs & Services > Credentials):
   - type **Web application**;
   - authorised JavaScript origins `https://sportsbooking-ahduni.web.app` and `https://sportsbooking-ahduni.firebaseapp.com`;
   - consent screen **External**, with the app name and the support email, then **Publish app** (while it is in Testing, only listed test users can sign in).
6. `cp deploy/gcp/production.env.example deploy/gcp/production.env` and fill it in (client ID, Super admins, sender, privacy grievance contact). `SUPER_ADMIN_EMAILS` takes `@ahduni.edu.in` addresses and, since 19 Dec 2026, personal `@gmail.com` addresses that may sign in as Super admins only (the owner wants up to four for now; any other domain stops the API at startup unless it is added to the optional `SUPER_ADMIN_PERSONAL_DOMAINS`, default `gmail.com`, which `deploy.sh` passes to Cloud Run only when set: open item 37, "we can add it on Firebase", so no code change is needed; [ADR-017](../../docs/05-decisions/ADR-017-staff-book-and-personal-super-admin.md)). Taking a Gmail out of the list and redeploying locks it out at its next request. The file is git-ignored. `deploy.sh` refuses to run without `GOOGLE_CLIENT_ID`, `SUPER_ADMIN_EMAILS` and one plain address in `PRIVACY_CONTACT_EMAIL` (#103: the api needs it in production, and the SPA is built with it for `/privacy`).

## Every release

```bash
./deploy/gcp/deploy.sh                 # image, migrations, api, scheduler job, hosting, smoke test
./deploy/gcp/deploy.sh --only hosting  # SPA only
./deploy/gcp/deploy.sh --only backend  # image, migrations, api, scheduler job
```

On Windows, run it from Git Bash as before: `deploy.sh` stops Git Bash from rewriting the `VITE_*` values (on 20 Dec 2026 a build turned `/api/v1` into `C:/Program Files/Git/api/v1` and the live site could not reach the API), and `pnpm check:dist` now refuses a bundle whose API base is not a path on the site. After a hosting deploy, open the site and check the sign-in page loads, not "We couldn't reach the server".

After the first deploy, also run `./deploy/gcp/deploy.sh --print-forwarded-for`. Check that `client_ip` in the api log is your own public IP. If it isn't, set `TRUSTED_PROXY_HOPS` in `config.env` so it is, and deploy again.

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

## Operations

| Task | How |
|---|---|
| Roll back the api | `gcloud run services update-traffic api --region asia-south1 --to-revisions <previous>=100` |
| Roll back the SPA | Firebase console > Hosting > release history > Roll back |
| Restore the database | `gcloud sql backups list --instance sports-db`, then `gcloud sql backups restore <id> --restore-instance sports-db` (or a point-in-time clone with `gcloud sql instances clone ... --point-in-time`) |
| Sign everyone out | Add a new `jwt-secret` version, then `gcloud run services update api --region asia-south1 --update-secrets JWT_SECRET=jwt-secret:latest` (same for the worker pool) |
| Rotate the SMTP password | Add a new `smtp-password` version, then redeploy the backend |
| Logs | Cloud Console > Cloud Run > api / worker > Logs (JSON lines, one per request) |
| Test email | Run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job, with the api image, settings and secrets ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)) |
| Handover | Add AU's owners in IAM and Firebase, move billing to AU's account, then remove developer access |

## Cost (ADR-016)

Nothing is billed by the second while nobody uses the app, apart from Cloud SQL. Expected: about $10 a month (it was about $48–55 with the worker pool and a warm `api` instance). The details and prices are in [ADR-016](../../docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md).

- **No worker pool.** Cloud Scheduler job `worker-tick` (service account `sports-scheduler`) calls `POST /api/v1/internal/tick` every minute. The api sends the due emails and runs the daily jobs during that request. The first deploy after this change creates the job, runs it once, then deletes the old worker pool.
- **`api` min 0** (`API_MIN_INSTANCES` in `config.env`). The wake-ups keep one instance warm at no cost, because request-based Cloud Run bills only while a request runs.
- **Artifact Registry** keeps the newest 2 images (`AR_KEEP_IMAGES`).
- **Re-run `setup.sh` once** before that deploy: it enables Cloud Scheduler, creates `sports-scheduler` and sets the image cleanup policy. It creates nothing twice.
- **Check it works:** `gcloud scheduler jobs describe worker-tick --location asia-south1` shows `lastAttemptTime` and a `status` with no error; the api log has a `POST /api/v1/internal/tick` with `200` every minute. A `403` there means `TICK_CALLER_EMAIL` or the audience does not match the job.
- **After the deploy:** `curl -sI https://sportsbooking-ahduni.web.app/api/v1/health` shows `Cache-Control: no-store` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, and `curl -s -o /dev/null -w '%{http_code}' https://sportsbooking-ahduni.web.app/assets/missing.js` answers `404`.
- **Budget alert:** in the console, Billing > Budgets & alerts, set a budget of $15 a month with alerts at 50%, 90% and 100%, so any surprise is seen early.

## Security hardening in `setup.sh` (cloud audit, 19 Dec 2026)

Re-running `setup.sh` applies these to the live project; it creates nothing twice. Run it outside booking hours.

- **Migrations run as their own account, `sports-migrate`.** Only it can read `migration-database-url`, the database owner's login. The api's `sports-runtime` loses that access, so code running in the api can never alter the schema.
- **Cloud SQL:** encrypted connections only (`--ssl-mode ENCRYPTED_ONLY`), and only through the Cloud SQL connectors (`--connector-enforcement REQUIRED`), so the public IP never accepts a plain password login. Also passwords of at least 16 characters that don't contain the user name, and maintenance on Sunday at 02:30 IST.
- **Cloud Build's source bucket** gets uniform access, public access prevention, and old source tarballs are deleted after 30 days.

Left to a person with the right access (not scripted):

- Trim project Owners and Editors to the people who need them.
- Remove `roles/editor` from the default compute service account.
- Set a budget alert and an uptime check.
- Disable old secret versions once `latest` works.
- Check the OAuth consent screen is **Published**.

**Direct `run.app` URL:** the api must stay public for Hosting, so a caller can skip Hosting and write their own `X-Forwarded-For` to change the IP that the per-IP limits see. Sign-in is also limited per email, and everything after sign-in per account, so this only weakens the per-IP sign-in limit. Closing it fully needs a load balancer with Cloud Armor (a monthly cost).
