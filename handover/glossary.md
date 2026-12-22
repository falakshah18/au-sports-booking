# Glossary

Words you will meet in the app, the docs and the code. Each entry says where the word comes from so you can check it. Code names are in `code style`. Times are always Indian Standard Time (IST, `Asia/Kolkata`).

For the rules behind these words see [business-rules.md](../docs/01-product/business-rules.md).

## People and roles

| Term | Meaning |
|---|---|
| Student | Anyone who books courts. Faculty and staff who play also use the student flow. Role `student`. They see only their own bookings. |
| Admin | A sports office staff role (`admin`). Checks IDs, cancels bookings, blocks courts, manages other Admins, reads history and the activity log. Cannot change booking rules, publish the rules text, or add sports and courts. Before 14 Dec 2026 this role was called Reception admin. |
| Super admin | The top staff role (`super_admin`). Does everything an Admin does, plus the Booking rules, Rules & regulations, Sports & courts, the Privacy notice and any change to another Super admin. See [permissions.md](../docs/03-architecture/permissions.md). |
| Staff | Admins and Super admins together. They never upload an ID card and never expire. Since 19 Dec 2026 they can also book courts for themselves (ADR-017), and their bookings carry a "Staff" mark. |
| Personal Super admin | A Super admin who signs in with a personal Gmail account instead of an `@ahduni.edu.in` one. Allowed only if listed in `SUPER_ADMIN_EMAILS`. Cannot book courts. See ADR-017. |
| Interim Super admin | The developer account that was the only Super admin when the site went live on 18 Dec 2026. To be replaced before handover (open item 1). |
| Sports office | The University's office that runs the facilities and owns the rules, part of the Office of the Dean of Students (University Centre; sports@ahduni.edu.in). Its feedback of 14 Dec 2026 shaped ADR-014. |
| Product owner | The person who gives the final answer on open items. Their decisions are dated in [open items](../docs/06-open-items.md). |
| Help Desk | The University Centre Help Desk, 079 6191 1001. The app sends students there (and to sports@ahduni.edu.in) for help: on sign-in, Profile ("Need a hand?") and in the privacy notice. Replaced the wrong "Sports office, ground floor, SAC" line on 21 Dec 2026. |
| Reception desk | The physical desk where students used to register. Staff can extend a student's access there (open items and business rules, Rule 5). |

## Courts, sports and booking

| Term | Meaning |
|---|---|
| Sport | A game with a name and a number of courts, for example Badminton with 5. Added and changed by a Super admin on Sports & courts. Table `sports`. |
| Court | One bookable place: a court, table, net or ground. The database calls it a venue (`venues`). Every court is booked whole by one student. Named "Court 1" and so on, or "Table 1", "Net 1", "Ground 1". |
| Whole court | One booking takes the entire court for the slot. There are no shared spots or player counts. Decided 14 Dec 2026 (ADR-014). |
| Spot, capacity | Left over from ADR-008, which let several students share a court. The columns `venues.capacity` and `bookings.spot_no` still exist. Capacity is `1` for every court. See [open item 18](../docs/06-open-items.md). |
| Slot | One bookable time on a court, 60 minutes by default. Slots come from the opening time, closing time and slot length in Booking rules. If the hours do not divide evenly, the last slot is shorter. |
| Operating hours | `opening_time` to `closing_time`. Default 08:00 to 21:00 every day. |
| Booking window | How many days ahead students may book (`advance_booking_days`). Default 0: same day only. |
| Booking | One student's claim on one court for one slot. Statuses: `CONFIRMED`, `CANCELLED_BY_USER`, `CANCELLED_BY_ADMIN`. There is no no-show status since 14 Dec 2026. |
| Daily quota | How many confirmed bookings a student may hold per sport per day. Default 1 (`default_daily_quota`, `quota_scope` = per sport). A cancellation gives the quota back. |
| Walk-in cutoff | A slot that has already started stays bookable while at least 15 minutes (`walk_in_cutoff_mins`) are left. |
| Self-cancel | A student cancelling their own booking. Allowed until 30 minutes before the start (`self_cancel_cutoff_mins`), or within 3 minutes of booking (the grace window). Switch: `enable_self_cancellation`. |
| Grace window | The 3 minutes after booking in which a student can undo a mistake. |
| Block | Staff closing a court for a time range, with a reason students see. Can repeat on weekdays up to `max_block_series_days` (183). Table `admin_blocks`. |
| Series | A recurring block. All its blocks share a `recurrence_group_id` and can be edited or deleted together. |
| Preemption | What happens when a block is saved over existing bookings: every overlapping confirmed booking is cancelled, quota is returned and the student gets an email with the block's reason. |
| Clash preview | The count of bookings and students a block or a sports change would cancel, shown before saving. Writes nothing. |
| Desk booking, manual booking | Staff booking a court for a student (`POST /admin/bookings/manual`). Skips the terms acceptance check; the daily quota still applies unless `bypass_quota` is set. The API exists; there is no screen for it yet. |
| Staff booking | A staff member booking for themselves. Not the same as a desk booking. |
| Invite card | The picture a student can share after booking, showing sport, court, day, time and the booker's first name. Since 21 Dec 2026 a "ticket" with the sport's action photo and the official logo. Friends do not book. |
| Sport tiles | The row of sport photos at the top of Book a court (`SportTiles.tsx`), each with "N free" for the day, from one `GET /slots/summary`. Replaced the sport chips on 21 Dec 2026. |
| Board | The courts × hours table of Book a court (`CourtsTimesBoard.tsx`): courts as rows ("layout A", kept by the owner on phones too), hours across. Replaced the phone hour list on 21 Dec 2026. |
| Today board | The staff page showing every court and hour for today, with who booked. Clicking a booked slot opens the slot panel with the booker's name, email and, since 22 Dec 2026, their ID card (front and back). |
| Roster | The list of who booked one court and slot. |
| WSP | The name the docs use for a recurring practice block the sports office schedules. Unverified: the docs do not spell the abbreviation out. |

## Verification and data

| Term | Meaning |
|---|---|
| ID check | A staff member looking at a student's front and back ID card photos and approving or rejecting them. Page: ID checks. |
| Verification status | `PENDING` (waiting or not started), `APPROVED`, `REVOKED` (rejected or stopped), `EXPIRED`. Only `APPROVED` students can book. |
| Access until | The date shown to students; stored as `verified_until`. Approval date plus 6 months, end-of-month clamped. Staff can set a different date. |
| Renewal | Everyone re-verifies every 6 months (`verification_validity_months`, ADR-012): send new photos, or staff extend at the desk. The student also accepts the rules again. |
| Expiry sweep | The daily job that sets `EXPIRED` after `verified_until` and cancels later bookings. |
| Expiry reminder | One email `expiry_reminder_days` (30) before `verified_until`. |
| Revoke | Staff stopping an approved student's access, always with a written reason. |
| Rejection reason | Compulsory text the student sees and is emailed. Four quick reasons: blurry photo, not an Ahmedabad University ID card, name mismatch, ID expired. There is no bulk reject. |
| Approve several | The bulk approve action. Rejecting is always one student at a time. |
| Terms, rules and regulations | The versioned rules text at `/terms`. Edited and published only by a Super admin. Since 22 Dec 2026 the same tick on `/terms` also agrees to the privacy notice. |
| Terms version | The version a student accepted (`users.terms_version`, `terms_accepted_at`). Publishing a new version asks everyone again. The built-in text is version `2026-12-21` (rewritten from the Sports Handbook 2026-27 on 21 Dec 2026; it was `2026-12-19`). |
| Consent | The tick box saying the student agrees the Sports Office may keep the ID photos to verify they are a current member of the University (`CONSENT_TEXT`, 21 Dec 2026). The photos are used only for that check. |
| Notice | The formal "letter" the waiting, rejected and renewal pages share (`Notice.tsx`, 21 Dec 2026): a white sheet with an AU Red top rule and "Ahmedabad University · Sports Office". |
| Retention | All personal data is deleted 6 months after access ended (ADR-011). Bookings and audit rows stay, linked to an anonymised account. |
| Tombstone | The anonymised account left after deletion, with the email `deleted-<id>@deleted.invalid`. |
| Orphan sweep | The daily job that deletes ID photo files that no student record points to. |
| Privacy notice | The public `/privacy` page. Since 21 Dec 2026 it shows the version a Super admin last published on the Privacy notice page (`/admin/privacy`), or the built-in notice (`defaultNotice.ts`) before that. No markers. Since 22 Dec 2026 everyone agrees to it with the terms on `/terms`, and a new published version asks everyone again (on 21 Dec nobody accepted it). Waiting for approval by the Sports Office and the University's legal office (open item 39). ADR-019. |
| `privacy_versions` | The table of published privacy notice versions (migration 0027). Version names are the IST date, then `.2`, `.3` the same day; `built-in` before the first publication. Each publication is a `PRIVACY_PUBLISHED` row in the Activity log. |
| Privacy version | The privacy notice version a person last agreed to (`users.privacy_version`, `privacy_accepted_at`, migration 0028, 22 Dec 2026), stamped with the terms acceptance. While it is not the current version (`GET /me` `terms.privacy_current_version`) the person is asked again on `/terms` before booking or sending photos. Every row started empty, so everyone agrees once after that deploy. |
| Agreement owed | `GET /me` `terms.must_accept`: the terms or the privacy notice (or both) must be agreed to on `/terms` before booking or sending photos (`agreement_due` in `services/terms.py`). Approvals and desk renewals never wait for it. |
| Built-in notice, built-in terms | The text the app shows until a Super admin publishes a version: `defaultNotice.ts` for the privacy notice, `TERMS_RULES` (version `2026-12-21`) for the terms. |

## System words

| Term | Meaning |
|---|---|
| Booking rules | The settings page (`/admin/settings`) for the `system_settings` row. Super admin only. |
| `system_settings` | A single database row holding every tunable number. Read on every request. |
| Outbox | The table `email_outbox`. Every email is written there in the same transaction as the change that causes it, then sent later. Failed sends retry. |
| Worker | In Docker Compose, a container that sends outbox emails and runs daily jobs. Not used in production since 19 Dec 2026. |
| Tick | `POST /api/v1/internal/tick`, called by Cloud Scheduler every minute. One pass of what the worker did: due daily jobs, then due emails. Only Google's signed token from the `sports-scheduler` account is accepted. ADR-016. |
| Scale to zero | Cloud Run runs no instance when nobody is using the app and starts one on demand. ADR-016. |
| Daily jobs | Run at about 00:05 IST (expire verifications, send reminders, orphan sweep), 03:00 (purge old outbox rows) and 03:15 (delete personal data). Each runs once a day; the result is a row in `job_runs`. |
| Audit log | Table `audit_logs`, append-only. Every staff change is recorded with who, what, when and before/after values. Shown to staff as the Activity log. |
| Activity log | The staff page that shows the audit log in plain English. |
| Manage | The second group of the staff navigation (called "More" until 21 Dec 2026): History & export, Staff & roles, Sports & courts, Booking rules, Rules & regulations, Privacy notice, Activity log. On phones it is the More tab. |
| Email problems banner | What Super admins see when emails or jobs fail. Retry is in the same place. |
| Migration | A numbered change to the database structure, in `backend/alembic/versions/`. The latest is 0028 (0026: `bookings.cancelled_at`; 0027: `privacy_versions`; 0028: `users.privacy_accepted_at` and `privacy_version`). The `migrate` job runs them on every deploy. |
| Seed | `python -m app.seed`. Creates the settings row and, only into an empty `sports` table, the University's 9 sports and 18 courts. `--dev` adds sample students and bookings and refuses to run in production. |
| Database roles | Two PostgreSQL logins: an owner role that changes the schema (used by `migrate`) and a least-privilege app role (used by the api). |
| `__session` | The session cookie. It has this name because Firebase Hosting forwards only a cookie called `__session` to Cloud Run. |
| CSRF token | A second, readable cookie whose value the front end sends in a header on every change, so another website cannot act for a signed-in user. |
| Request ID | A short id on every request and log line, for tracing. Logs carry no personal data. |
| PWA | Progressive web app. Students can install the site to the home screen. A service worker keeps the app files, never `/api` answers, and shows a Reload button when a new version is ready (ADR-015). |
| Mailpit | A local fake mailbox used in development at http://localhost:8025. |
| MSW, mock backend | A browser-side fake API used when `VITE_USE_MOCKS=true`. Development only. |
| `AUTH_TEST_MODE` | A switch that lets developers sign in without Google. The app refuses to start with it on unless `APP_ENV` is `development` or `test`. |
| AU Native, AU Red | The design system of the app (ADR-018) and its red. Names in the docs and code only: the app itself never says "AU" (ADR-020). |
| Official logo | Ahmedabad University's own logo from ahduni.edu.in (`Wordmark.tsx`): all-white on AU Red bars and the dark sign-in page, full colour on light bars, the mark alone in compact phone bars and as the app icon (ADR-020). |
| ADR | Architecture decision record. One short file per decision in [docs/05-decisions](../docs/05-decisions/README.md). |
| Open item | A numbered question or decision in [docs/06-open-items.md](../docs/06-open-items.md). |
| P0, P1, P2 | Issue priority labels, P0 highest to P2 lowest. |
| Blaze plan | Firebase's pay-as-you-go plan. Required for Cloud Run, Cloud SQL and Secret Manager. |
