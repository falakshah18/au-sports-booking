# V1 Launch Checklist

Project: `sportsbooking-ahduni`
Live URL: https://sportsbooking-ahduni.web.app (**live since 18 Dec 2026**, deployed by Suryaraj)
Related issues: #296 (deploy to Firebase Hosting + Cloud Run + Cloud SQL), #297 (send emails from an @ahduni.edu.in mailbox)

## Status (18 Dec 2026)

Steps 1-6 are done and the app is live. Checked on 18 Dec:
- Billing is on.
- The api health check through Hosting answers 200.
- The worker pool ran 1 instance on the same image as the api, and the api ran with `min 1` / `max 2` instances. `deploy.sh` as written now (ADR-016) replaces the pool with the Cloud Scheduler job `worker-tick` and sets the api to `min 0` / `max 2`. Not verified: needs gcloud access, to see whether a deploy since 18 Dec 2026 has already done this (`gcloud scheduler jobs describe worker-tick --location asia-south1`).
- Cloud SQL `sports-db` (PostgreSQL 16, db-f1-micro) and the private `sportsbooking-ahduni-id-cards` bucket exist.
- All four secrets are in Secret Manager.
- The logged client IPs are real client addresses, not Google proxy addresses.

**Interim set-up, to change before handover:**
- **Super admin:** Suryaraj (a developer) is a Super admin. The sports office manager and deputy still have to be added, and the developer removed, before handover (#33, now in #296).
- **Grievance contact (#103):** *settled 21 Dec 2026.* The privacy notice now names the University's own contacts (sports@ahduni.edu.in, the Sports Office, the Help Desk on 079 6191 1001 and the Grievance Redressal procedure) and no longer shows `PRIVACY_CONTACT_EMAIL` ([ADR-019](05-decisions/ADR-019-privacy-notice-in-app.md)). The setting is still required by `deploy.sh` and by the api in production, so keep the interim value until it is dropped or repurposed ([open items](06-open-items.md) item 40).
- **Sender (interim since 21 Dec 2026, #297):** emails go from a developer's personal Gmail account, with its App password in `smtp-password` (v3). This replaces the earlier `@ahduni.edu.in` interim mailbox, whose App password Gmail refused. It is **not** the 17 Dec decision (an `@ahduni.edu.in` sender) and must change before handover: AU gives a shared sports office mailbox (check that App passwords are enabled for it), create its App password, `gcloud secrets versions add smtp-password`, update `SMTP_USERNAME` / `SMTP_FROM` in `deploy/gcp/production.env` and run `deploy.sh --only backend`. Until then `EMAIL_DAILY_LIMIT` is **400**, because a personal Gmail sends about 500 a day (Workspace allows 2,000), and mail may show the personal address as the sender and land in spam more often. Replies go to the sender unless `SMTP_REPLY_TO` is set. Never write the address in the repo (it is public).

## Before the AU Native release (feat/au-native-final, 22 Dec 2026)

The next deploy carries the AU Native redesign, the privacy notice editor and the rewritten terms. Do these with it:

- [ ] **Migrations 0026 and 0027** run on Cloud SQL: 0026 adds `bookings.cancelled_at` (#320), 0027 adds the empty `privacy_versions` table ([ADR-019](05-decisions/ADR-019-privacy-notice-in-app.md)). The deploy runs them in its migrate job (`alembic upgrade head`) before the api is updated; check the job log afterwards.
- [ ] **Tell the Sports Office that everyone agrees to the terms again.** The built-in terms are now version `2026-12-21` (from the Sports Handbook 2026-27). If no Super admin has published rules on Rules & regulations, every student and staff member is asked to agree at their next sign-in; booking is refused until they do. If rules *were* published earlier, those keep showing: a Super admin re-publishes from the new text (open item 30).
- [ ] **Privacy notice approved.** The Sports Office manager and the University's legal office approve the notice (the built-in text the app shows now) and the terms ([open items](06-open-items.md) item 39). A Super admin then publishes the approved notice on **Privacy notice** (`/admin/privacy`) and, if the terms change, on **Rules & regulations**. **Launch blocker.**
- [ ] **Photos of students.** The Sports Office agrees to the action photos shown in the app ([photo credits](02-design/au-native/README.md#photo-credits), [open items](06-open-items.md) item 41). **Launch blocker.**
- [ ] **Sender name, by hand.** Set the GitHub repository variable `SMTP_FROM` so its display name reads **"Ahmedabad University Sports Booking"**, e.g. `gh variable set SMTP_FROM --repo <owner>/<repo> --body 'Ahmedabad University Sports Booking <sending mailbox>'`, and the same in `deploy/gcp/production.env` for manual deploys. The code default and `production.env.example` already say so; the live variable is not in the repo, so nobody can change it in a pull request ([ADR-020](05-decisions/ADR-020-official-logo-and-university-name.md)).
- [ ] After the deploy, on a phone: the sign-in page shows the official logo and the photo; the home-screen icon is the University's mark and reads "Sports Booking" (an installed app may need reinstalling to pick up the new icon and name); `/privacy` shows "Privacy notice" with "Last updated"; Today's slot panel shows the booker's ID card.

## With the privacy notice agreement (22 Dec 2026)

Product owner, 22 Dec 2026 ([ADR-019](05-decisions/ADR-019-privacy-notice-in-app.md), amended): everyone agrees again whenever the terms or the privacy notice change. Do these with the deploy that carries it:

- [ ] **Migration 0028** runs on Cloud SQL (it adds `users.privacy_accepted_at` and `users.privacy_version`, both empty for every existing row). The migrate job runs it before the api is updated; check the job log afterwards.
- [ ] **Tell the Sports Office that everyone agrees once more.** Nobody has a privacy agreement on file yet, so at their next visit every student, and every staff member who books, is sent to `/terms` once ("Please agree to the new privacy notice") and cannot book or send photos until they tick. Approvals and desk renewals are not held up. An app still open from before the deploy gets an error on agree until its "Reload" update toast is tapped ([ADR-015](05-decisions/ADR-015-installable-app-service-worker.md)).
- [ ] **Super admins know that publishing asks everyone again.** Each publication on Privacy notice or Rules & regulations now sends everyone back to `/terms`; an unchanged text publishes nothing. The editor will not publish the built-in notice untouched: edit it (the approved wording) first (24 Dec 2026, [open item 56](06-open-items.md)). Publish the approved notice and terms (item 39) together, so people agree only once.

**Still to check:**
- A test email reaching an `@ahduni.edu.in` inbox and an outside inbox, inbox not spam (#297).
- Sign-in on Chrome, Safari and Firefox.
- An ID card upload and approval on the Cloud Storage mount.
- The `/assets/**` cache header from Hosting.
- That the OAuth consent screen is published (step 5). While it is in Testing, only listed test users can sign in.

**Deploys:** after the one-time setup in [07-operations/ci-cd.md](07-operations/ci-cd.md), every push to `main` whose tests and scans all pass deploys itself through GitHub Actions. Until that setup is done, `bash deploy/gcp/deploy.sh` is the only way.

The original steps are kept below, ticked.

Steps 1 and 2 were the blockers. Steps 1, 2, 3 and 5 are done by the project owner. Steps 4 and 6 run the deploy scripts. Step 7 is the handover after launch.

## Order of work

1. Do step 1.
2. Do steps 3 and 5 in parallel (they are independent).
3. Do the first three bullets of step 2 (mailbox, 2-Step Verification, App password).
4. Run step 4.
5. Store the app password (the last two bullets of step 2: store it, then re-run `setup.sh`). It has to come after step 4.
6. Run step 6.
7. Hand over (step 7).

---

## 1. Upgrade Firebase to the Blaze plan

- [x] Open the Firebase console and select the `sportsbooking-ahduni` project.
- [x] Click the gear icon, then **Usage and billing**, then **Modify plan**.
- [x] Choose **Blaze** and attach a billing account.
- Cost: about ₹1,050 a month before GST (USD 11.36 at Mumbai list prices, almost all Cloud SQL), ₹12,900 for 2027 in the Expected scenario ([cost model](07-operations/cost-model.md), [ADR-016](05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)); not yet checked against a real bill.
- Why: Cloud Run and Cloud SQL need billing, so nothing deploys without it.

## 2. Set up the sending mailbox (issue #297)

- [x] Pick one `@ahduni.edu.in` mailbox for the app's emails (interim: Suryaraj's own mailbox; a shared one is still to come). A shared address such as `sports-booking@` is better than a person's, so emails keep working when someone leaves.
- [x] The mailbox owner turns on **2-Step Verification** for it.
- [x] The owner creates an **App password** in Google Account settings (Security -> App passwords).
- [x] After step 4 has run, store the password as a secret:

```bash
echo -n "<app password>" | gcloud secrets create smtp-password --data-file=- --project sportsbooking-ahduni
```

- [x] Run `bash deploy/gcp/setup.sh` again. It only grants the runtime account access to secrets that already exist, so without this re-run the deploy in step 6 fails because the app cannot read `smtp-password`.

Notes:
- Do not paste the app password into chat, issues or commits.
- If the owner cannot see App passwords, the University's Google Workspace admin may have disabled them. The University's IT team would need to enable them. This is the most likely blocker.
- **20 Dec 2026:** Gmail refused the stored App password (`535 5.7.8 Username and Password not accepted`), so no email has gone out yet. Gmail hangs up after a refused AUTH PLAIN instead of replying, which the app logged as `SMTPServerDisconnected` and retried; since #316 the app logs in with AUTH LOGIN, so a refused password shows as an auth problem on Email problems and sending pauses. Fix: the mailbox owner checks 2-Step Verification is on, creates a new App password, and adds it with `gcloud secrets versions add smtp-password --data-file=-`; then redeploy the backend (`deploy.sh --only backend`) and run the test email.

## 3. Send the Super admin emails

- [ ] Collect the `@ahduni.edu.in` addresses of the sports office manager and their deputy (interim: Suryaraj is the Super admin).
- [x] Give them to the developer. They become the first Super admins.

## 4. Run the setup

Do this once step 1 is done (steps 2, 3 and 5 are needed later, by step 6). It creates the database, storage and secrets.

Needs:
- `gcloud`, logged in (`gcloud auth login`) as a project **Owner**.
- `psql` 15 or newer, `cloud-sql-proxy` and `openssl` on the PATH.

```bash
bash deploy/gcp/setup.sh
```

- [x] Setup script finished without errors.

## 5. Create the Google sign-in client

- [x] In the GCP console for `sportsbooking-ahduni`, go to **APIs & Services -> Credentials -> Create OAuth client ID -> Web application**.
- [x] Add these two authorised origins:
  - `https://sportsbooking-ahduni.web.app`
  - `https://sportsbooking-ahduni.firebaseapp.com`
- [x] Set the consent screen to **External**, with the app name and a support email.
- [ ] Publish the app (consent screen -> **Publish app**). While it is in Testing, only listed test users can sign in.
- [x] Copy the **Client ID** and give it to the developer. It is not a secret.

## 6. Deploy

- [x] Install `firebase-tools` and `pnpm`, then run `firebase login`.
- [x] Create the settings file and fill it in:

```bash
cp deploy/gcp/production.env.example deploy/gcp/production.env
```

  Set `GOOGLE_CLIENT_ID`, `SUPER_ADMIN_EMAILS`, and `SMTP_USERNAME` / `SMTP_FROM` to the real mailbox from step 2 (the example values are placeholders). The file is git-ignored. `SUPER_ADMIN_EMAILS` may hold `@ahduni.edu.in` addresses and, since 19 Dec 2026, personal `@gmail.com` ones (Super admin only, up to four for now, [ADR-017](05-decisions/ADR-017-staff-book-and-personal-super-admin.md)); any other domain stops the API at startup.
- [ ] Before handover, take every personal `@gmail.com` address out of `SUPER_ADMIN_EMAILS` that AU does not want to keep, and redeploy: those accounts are signed out at their next request ([ADR-017](05-decisions/ADR-017-staff-book-and-personal-super-admin.md)).
- [x] Run the deploy script:

```bash
bash deploy/gcp/deploy.sh
```

- [x] Open https://sportsbooking-ahduni.web.app and check that sign-in works.
- [ ] Send a test email and check that it arrives (not yet confirmed). `deploy.sh` does not do this. Run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job, using the api image, settings and secrets (see `deploy/gcp/README.md`).
- [ ] Add `PRIVACY_CONTACT_EMAIL` to `deploy/gcp/production.env` before the next deploy (#103, added after the first deploy): `deploy.sh` now stops without it, and the api refuses to start in production without it. *Since 21 Dec 2026 `/privacy` no longer shows it (the notice names the University's own contacts, ADR-019), but the setting is still required.*
- [ ] Run `bash deploy/gcp/deploy.sh --print-forwarded-for` and check that `client_ip` is your own public IP and `edge_ip` a Google address. If `client_ip` is a Google address and `edge_ip` is empty, change `TRUSTED_PROXY_HOPS` in `deploy/gcp/config.env` to the number of `X-Forwarded-For` entries and deploy again. The rate limiter relies on it. *Unticked on 25 Dec 2026: until then the command could not show `client_ip` at all (it asked for `/api/v1/health`, which production does not log), so run it again.*

## 7. After launch

- [ ] Replace the interim Super admin and sender (see Status above). The grievance contact was settled on 21 Dec 2026.

- [ ] The sports office runs user acceptance testing (UAT) and signs off.
- [ ] Transfer the project and billing to Ahmedabad University.

Billing and monitoring (from the [cost model](07-operations/cost-model.md#8-optimisation-ranked), 22 Dec 2026; open item 52):

- [ ] Raise or remove the Firebase spend cap on Cloud Run (₹100 a month) before 1 Jan 2027; it was lifted for December 2026 only.
- [ ] Raise the budget alert from ₹500 to about ₹1,500 a month.
- [ ] Destroy the two disabled secret versions (`database-url` v1, `smtp-password` v1).
- [ ] Delete the leftover Cloud Run job `worker`.
- [x] Uptime check `api-health` points at `/api/v1/health` (corrected 23 Dec 2026).

---

## Other open issues

- #103 (P1): Privacy notice, consent text and DPDP data handling / ID photo deletion procedure. *Updated 21 Dec 2026:* the notice lives in the app with no placeholders, names the University's own contacts (the grievance contact question is closed) and is edited by Super admins ([ADR-019](05-decisions/ADR-019-privacy-notice-in-app.md)); the under-18 question was withdrawn (everyone is over 18). Still open: approval of the text by the Sports Office and the University's legal office ([open items](06-open-items.md) item 39).
- #268 (P2): Redraw wireframes AD10 / AM01 (Reception Home) with the Block courts card
