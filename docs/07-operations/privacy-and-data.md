# Privacy and data handling

Owner: the Sports Office of Ahmedabad University, part of the Office of the Dean of Students (data fiduciary under the DPDP Act, 2023). Issue #103. Retention: [ADR-011](../05-decisions/ADR-011-data-retention.md), [business-rules Rule 5](../01-product/business-rules.md).

**The public notice** is `/privacy` ("Privacy notice"; works signed out and at every stage). Since 21 Dec 2026 it lives in the app and **only Super admins change it** ([ADR-019](../05-decisions/ADR-019-privacy-notice-in-app.md)):

- A Super admin edits it on **Privacy notice** (`/admin/privacy`) as plain text (`## ` heading, `- ` bullet, blank line between paragraphs), with a live preview, and publishes it as a new version (`POST /admin/privacy`). Each version is a row in `privacy_versions` (migration 0027) and one `PRIVACY_PUBLISHED` row in the Activity log. Admins cannot open the editor.
- Until the first publication, and whenever `GET /privacy` cannot be loaded, the page shows the **built-in notice** in `frontend/src/features/privacy/defaultNotice.ts`, which is also what the editor starts from.
- The page shows "Last updated {date}", with no version number, no draft line and no `{{TO_CONFIRM}}` markers. It has a **Back** link (22 Dec 2026) to the page the person came from, else to `/`.
- **Everyone agrees to it again when it changes (product owner, 22 Dec 2026, amending ADR-019; on 21 Dec a new notice asked nobody to accept anything).** The one tick on `/terms` ("I have read and agree to the terms and conditions and the privacy notice.") agrees to the terms and the notice together, and records the notice version agreed to (`users.privacy_accepted_at`, `users.privacy_version`, migration 0028). Each Super admin publication of a changed notice asks students, and staff who book, to agree again before their next booking or ID-photo upload, whatever their status; the `/terms` page says the notice changed and links to it. Nobody had an agreement before migration 0028, so after its deploy everyone agrees once at their next visit. Republishing the same text, or a developer editing the built-in text, asks nobody. The first publication asks everyone again; the editor keeps Publish off until the built-in text is edited, so an untouched built-in notice is never published (24 Dec 2026, [open item 56](../06-open-items.md)). Staff approving or renewing a student at the desk are never held up by it.
- The built-in text is the one described in this document. **It still needs sign-off by the Sports Office and the University's legal office before launch**; a Super admin then publishes the approved wording.

## Decisions

From Falak (13 Dec 2026, F5, F6, F10) and Naman (14 Dec 2026, H5, R7, which override F5 where they differ), and the retention decisions A2, G28 and G29:

1. **English only for V1** (F5).
2. **Approval:** the notice text is approved by the Sports Office manager and the University's legal office before launch (approver names and date still to record, see the launch blockers). Since 21 Dec 2026 the published versions are rows in `privacy_versions` with the `PRIVACY_PUBLISHED` audit rows (the built-in text's history is in git); with `users.id_card_consent_at`, `users.terms_accepted_at` / `terms_version` and (since 22 Dec 2026, migration 0028) `users.privacy_accepted_at` / `privacy_version` they show what each person saw and agreed to.
3. **Grievance contact** (H5; **settled 21 Dec 2026**, see below). *History:* the 14 Dec decision was an official AU legal / privacy role address, never a person's own email. On 17 Dec 2026 the project owner decided that **for now (interim) the grievance contact is the Super admin's address**. This reverses the 14 Dec decision until AU legal gives an official address. The address is **configuration, never committed** (the repo is public): set `PRIVACY_CONTACT_EMAIL` in `deploy/gcp/production.env` for the live Firebase / Cloud Run deployment (`deploy.sh` stops without it, passes it to the api and worker, and builds the SPA with it as `VITE_PRIVACY_CONTACT_EMAIL`), or in the root `.env` for a Docker Compose stack (the compose file passes it to the SPA build). `/privacy` shows it as a mail link. It must be one plain address (`name@domain`, no display name; see the `PRIVACY_CONTACT_EMAIL` row in [security.md](../04-engineering/security.md)). The API **refuses to start in production** while it is empty, malformed or a placeholder, and `/privacy` shows a visible `TO_CONFIRM` "contact not configured" gap if a build lacks it or was given anything but one plain address. *Settled 21 Dec 2026 ([ADR-019](../05-decisions/ADR-019-privacy-notice-in-app.md)):* the notice now names the University's own contacts in its text: questions, requests and complaints to **sports@ahduni.edu.in** or the **Sports Office, Office of the Dean of Students, University Centre**; booking help from the **University Centre Help Desk, 079 6191 1001**; an unresolved complaint through the University's **Grievance Redressal procedure** (Institutional Compliance page on ahduni.edu.in, https://ahduni.edu.in/institutional-compliance/), and then the Data Protection Board of India. `/privacy` no longer shows `PRIVACY_CONTACT_EMAIL`. The API still refuses to start in production without that setting and the deploy still passes it; whether to drop it or keep it for a future privacy officer address is open (TODO, section 0).
4. **Everyone is over 18** (decision of the product owner, 21 Dec 2026, [ADR-019](../05-decisions/ADR-019-privacy-notice-in-app.md)): students are adults from their first year, and faculty and staff are employees. The notice has no section for minors, the photo step does not point to one, and the app asks for no age or guardian consent. This replaces the 14 Dec 2026 assumption (H5) that 17-year-old first years were expected, and closes the launch blocker that waited on a written legal answer about verifiable parental consent.
5. **Requests inbox** (F6; **settled 21 Dec 2026**): privacy requests go to **sports@ahduni.edu.in**, the Sports Office's own address (from the Sports Handbook 2026-27), from the person's `@ahduni.edu.in` account, or in person at the Sports Office with the University ID card. App emails still say "Please don't reply to this email" because replies go to the sending mailbox; whether `SMTP_REPLY_TO` should be set to sports@ahduni.edu.in is for the Sports Office to say. Never the team's temporary Gmail.
6. **Retention** (A2, G28, G29): all of a person's personal data is deleted 6 months after their access ends (`EXPIRED`, or `REVOKED` with no renewal; a renewal before then cancels it); people never approved (`PENDING` or rejected with photos) are deleted 6 months after their last upload or rejection (or their last sign-in if they never sent photos); bookings and audit rows are kept but linked to an anonymised user (tombstone email, name and email removed from that user's audit details). Photos can be deleted earlier on request (#44, below).
7. **No phone number** is collected (F10). **Faculty and staff who play** use the same flow as students and re-verify every 6 months (R7), so the notice speaks to "students, faculty and staff who play".
8. **What the ID photos are for** (21 Dec 2026): the photos are used **only to verify** that the person is a current student or employee of Ahmedabad University, and for no other purpose. Staff also see them on Today's slot panel to check, at the court, that the person playing is the one who booked (22 Dec 2026, below); that is the same check, not a new use.
9. **What booking records are for** (21 Dec 2026, from the Sports Handbook 2026-27): the app keeps who booked each court and for which hour. If a facility or equipment is damaged, or an incident is reported, the Sports Office may use these records to find out who was using the court at that time. The built-in terms say the same (rule 9, terms version `2026-12-21`).

Built: the daily `purge_expired_personal_data` job (03:15 IST, #151 via #218; [booking-engine.md](../03-architecture/booking-engine.md), [database.md](../03-architecture/database.md#retention)), the Super admin **Delete ID photos** action (`DELETE /api/v1/admin/users/{id}/id-card`, #44 via #214) and the daily ID card orphan sweep (#119 via #220). Staff, former staff who acted, and `SUPER_ADMIN_EMAILS` are never purged.

### Before the notice can be approved (launch blockers)

| Item | Status | Where it goes |
|---|---|---|
| ~~Legal's written answer on under-18 students (H5)~~ | **Withdrawn 21 Dec 2026:** everyone is over 18 (decision 4) | — |
| ~~Grievance contact~~ | **Settled 21 Dec 2026:** sports@ahduni.edu.in, then the University's Grievance Redressal procedure (decision 3) | Notice "Contact and complaints" |
| ~~Sports office request inbox~~ | **Settled 21 Dec 2026:** sports@ahduni.edu.in (decision 5); `SMTP_REPLY_TO` still unset | Notice "Your choices", deletion procedure |
| Approval of the notice by the Sports Office manager and the University's legal office; then a Super admin publishes it on `/admin/privacy` | **Open: launch blocker** | Decision 2 above, [LAUNCH_CHECKLIST.md](../LAUNCH_CHECKLIST.md) |
| The Sports Office agrees to the photos of students on the sign-in page, sport tiles, sheets and invite cards ([photo credits](../02-design/au-native/README.md#photo-credits)) | **Open: launch blocker** | [Open items](../06-open-items.md), item 41 |
| Request log retention 30 days (#100) and backups about 5 weeks (#99) | Log retention and the search-term exclusion are set by `deploy/gcp/setup.sh` (#313); backups (#99) not checked | The notice states both |

## Data inventory

| What | Source | Purpose | Where stored | Who can see it | Retention | How it is deleted |
|---|---|---|---|---|---|---|
| Google name, AU email | Google sign-in | Know who books | `users` | Staff roles (all) | 6 months after access ends; never approved: 6 months after the last upload or rejection (A2, G28, G29; job #151) | Retention job `purge_expired_personal_data` (anonymises the row: tombstone email `deleted-<id>@deleted.invalid`, name removed) |
| Programme, admission year, graduation year | No longer collected since 14 Dec 2026 (ADR-014); only values stored before then remain | Were checked against the ID card | `users` | Staff roles (all) | Same, deleted with the other personal data | Retention job |
| ID card photos picked but not yet sent (since 23 Dec 2026) | The student's own picks on `/onboarding/photos` | Keep the photos when the browser discards the tab while the camera app is open | The browser's IndexedDB on that device (database `au-sports-booking`, store `onboarding-draft`), tagged with the student's user id and a random marker of the tab that picked them (sessionStorage `onboarding-draft-tab`, nothing about the student); nothing is written if the browser blocks sessionStorage | The device's owner | At most 1 hour after the last photo was picked (`DRAFT_MAX_AGE_MS`, 24 hours until 23 Dec 2026; the owner decides the final value, [open item 54](../06-open-items.md)), and only in that tab; earlier when sent, signed out or the session ends. A copy that is older, from another tab (a new tab or a reopened browser) or another user's is deleted instead of restored the next time the photo page opens. Limits: a copy left by a closed tab stays in IndexedDB until the photo page next opens, the student signs out or the session ends on that device; a browser that restores its tabs, or "Duplicate tab", copies the tab's marker, so that tab can restore the photos within the hour; a copy from the 24-hour version (no marker) is deleted the first time the photo page opens | Deleted by the app on send, sign-out and session end, and by a timer an hour after the last pick while the tab stays open (`frontend/src/features/onboarding/draft.ts`); never sent anywhere except in the student's own upload. The built-in privacy notice does not mention it ([open item 39](../06-open-items.md), sign-off) |
| App files on the device | The app itself (ADR-015) | Open the app at once and offline | The browser's Cache Storage, kept by the service worker | The device's owner | Until the next version replaces them or the student clears site data | The worker deletes older versions; nothing personal is ever in it (no `/api/` response, no ID photo, no booking) |
| ID card photos (front, back) | Student upload (`POST /me/onboarding`) | Only to verify that the person is a current student or employee of the University (decision 8) | WebP files on the private volume `ID_CARD_STORAGE_DIR` (on Cloud Run a private Cloud Storage bucket mounted there, [ADR-013](../05-decisions/ADR-013-firebase-hosting-cloud-run.md)); DB keeps only the random relative path | Staff only (both roles, Super admin and Admin, hold `REVIEW_IDS`), via `GET /api/v1/admin/users/{id}/id-card/{side}`: in ID checks, and since 22 Dec 2026 on Today's slot panel for the person who booked that court (see [Who can see what](#who-can-see-what)); each view is logged with the staff member's id and the side | Same, or earlier on request | Retention job, or staff "Delete ID photos" (below) |
| `id_card_consent_at` | Consent tick on `/onboarding/photos` | Proof of consent | `users` | Staff roles | With the photos | Cleared when photos are deleted |
| `terms_accepted_at`, `terms_version` (#150, #216) | Terms tick on `/terms`, before the ID photos every time, renewals included (ADR-014, 18 Dec 2026) | Proof the current terms were accepted | `users` | Staff roles | With the user row | Retention job |
| `privacy_accepted_at`, `privacy_version` (migration 0028, 22 Dec 2026) | The same tick on `/terms`, stamped with the terms acceptance; asked again whenever a Super admin publishes a new notice ([ADR-019](../05-decisions/ADR-019-privacy-notice-in-app.md), amended) | Proof the current privacy notice was agreed to | `users` (the versions also in the `TERMS_ACCEPTED` audit row) | Staff roles (Activity log); the person themselves (`GET /me`) | With the user row | Retention job (cleared with the terms acceptance) |
| Verification status, `verified_until`, approver and date, `expiry_reminder_sent_at` | Staff action, daily jobs | Access control | `users` | Staff roles | With the user row | Retention job |
| Rejection or stop-access reason (code, message, date, who) | Staff action | Tell the student what to fix | `users` | The student; staff roles | With the user row | Retention job |
| `last_sign_in_at` | Sign-in | Staff & roles list, support | `users` | Staff roles | With the user row | Retention job |
| Bookings (court, time, status, cancellation reason) | Student / staff | Run the courts; find who was using a court if damage or an incident is reported (decision 9) | `bookings` | Both staff roles (History & export); students see their own bookings only | Kept, linked to the anonymised user after deletion (G29) | Not deleted |
| `audit_logs` | System | Accountability | `audit_logs` | Both staff roles (Activity log) | Kept; the deleted user's name and email are removed from its details (G29, through a `SECURITY DEFINER` function, G36) | Not deleted |
| `email_outbox` (address, template data) | System | Send emails | `email_outbox` | Nobody in the app (both staff roles see failures in the Activity log, #81; only a Super admin can retry one) | `SENT`/`FAILED` rows 90 days (`EMAIL_OUTBOX_RETENTION_DAYS`); the person's rows also go with the retention job | Daily worker job |
| App/access logs (`user_id`, IP) | Server | Run safely | Application logs (Cloud Logging on Cloud Run); Cloud Run request-log entries with `?q=` are excluded by `deploy/gcp/setup.sh` (F-17) | Operators | 30 days (enforced by `deploy/gcp/setup.sh`, #100/#313) | Log rotation |
| Privacy notice versions (`privacy_versions`, migration 0027) | Super admin publishes on `/admin/privacy` | Show the current notice; keep a record of what was shown when | `privacy_versions` (text, version, date, publisher's id) | Anyone (the current text, `GET /privacy`); Super admins (the publisher's name) | Kept; never changed | Not deleted; `published_by` is set to `NULL` if the publisher's row is ever deleted |
| Backups | System | Recovery | Cloud SQL daily backups (14 kept) and 7 days of point-in-time recovery, encrypted by Google ([deploy/gcp/setup.sh](../../deploy/gcp/setup.sh), ADR-013); the ID photo bucket has no separate backup | Operators | 14 days for the database (the notice still says about 5 weeks, #99, [open item 29](../06-open-items.md)); photos: see open item 29 (Cloud Storage soft delete) | Expire on their own |

Not collected: phone or enrolment numbers, date of birth, analytics or advertising trackers. **Location (since 23 Dec 2026, [ADR-021](../05-decisions/ADR-021-campus-geofence.md)):** when a student books a court and the campus check is on, the browser sends its position (`latitude`, `longitude`, `accuracy_m`) so the server can check it is on campus; it is used for that answer only and is never stored or logged. Staff are never asked. Fonts and icons are self-hosted (ADR-010). The only cookies are `__session` and `csrf_token` (strictly necessary, so no cookie banner).

Third parties: Google only (sign-in, hosting on Firebase and Google Cloud, and email sent through Gmail's SMTP: from an `@ahduni.edu.in` mailbox in production, ADR-013, or the team's temporary Gmail account until it is ready, #145, #297).

`backend/tests/unit/test_privacy_notice.py` checks the built-in notice (`defaultNotice.ts`) against the code for the claims the backend decides: the 90-day email copies (`EMAIL_OUTBOX_RETENTION_DAYS`), the two cookies, photos only to staff, deletion and the activity log for staff, and no phone or date-of-birth column. A notice a Super admin publishes is not checked by tests: whoever changes one of these rules in the code must also check the published notice.

## Who can see what

| Who | What they see |
|---|---|
| Anyone, signed out too | The privacy notice (`/privacy`) and the sign-in page. Nothing personal. |
| A student | Their own name, email, ID check, terms acceptance and bookings. On a court they see only whether a time is available or booked, never who booked it. Never another person's photos. |
| Admin and Super admin (both hold `REVIEW_IDS`) | Every student's name, email, ID check status and booking history; ID card photos in ID checks; and, **since 22 Dec 2026, the ID card (front and back) of the person who booked a court, on Today's slot panel** (desktop side panel and phone sheet), under their email, so staff at the court can check the person playing is the one who booked. Not shown for a staff member's own booking (staff have no ID photos). The Activity log. |
| Super admin only | Booking rules, Rules & regulations, Sports & courts, the Privacy notice editor, retrying a failed email. |
| Operators (Google Cloud project) | Logs (30 days), the database and its backups, the photo bucket. |

The slot panel's photos come from the same staff-only endpoint as ID checks (`GET /api/v1/admin/users/{id}/id-card/{side}`, `Cache-Control: no-store`): it serves any student's photos to staff with `REVIEW_IDS`, whatever their status, and logs each view ("ID card photo viewed", the staff member's id, the student's id and the side; never the file path). The built-in notice says ID photos are shown only to the Sports Office staff who check IDs (Super admins and Admins), which covers this.

## Consent

The page is titled "Your Ahmedabad University ID card". The checkbox on `/onboarding/photos` is unticked by default and reads word for word (21 Dec 2026): "I agree that the Sports Office may keep these photos to verify that I am a current member of Ahmedabad University. They are never shown to other students." Its description reads: "The photos are used only for this check. They are kept until 6 months after your access ends (or after your last upload or rejection, if your ID is never approved), or until you ask the Sports Office to delete them." Below it, "How we use your data" (`/privacy`, with a shield icon) opens in a new tab so chosen photos are not lost, and a line says that sending the photos also confirms the terms and conditions (a link to `/terms`), as at each renewal. There is no under-18 line any more. The send button stays enabled: pressing it without the tick shows "Tick the box to agree before you send your photos." under the box and moves focus there (an accessible alternative to a disabled button). The server refuses without `consent=true` (`400 INVALID_ONBOARDING`) and stores `id_card_consent_at`. The photo consent is separate from the terms tick (G27, #216); terms are accepted again at every renewal (Rule 5), including a renewal done at the desk (R6).

Withdrawing consent = the deletion procedure below; the student must upload photos again before booking.

## Procedure: delete a student's ID photos / withdraw consent

For a Super admin or an Admin (both roles hold `DELETE_ID_PHOTOS`; the request is usually handled by the Super admin). Target: done within 7 days of the request.

1. **Request.** The student writes to **sports@ahduni.edu.in** from their own `@ahduni.edu.in` address, or asks **in person at the Sports Office** (Office of the Dean of Students, University Centre) and shows their University ID card; the staff member notes the request for a Super admin. If an email comes from any other address, reply asking them to write from their University account. Never use the team's Gmail for these requests.
2. **Delete.** Open ID checks, find the student, press **Delete ID photos**. This calls `DELETE /api/v1/admin/users/{id}/id-card` (#44), which is audit-logged (`ID_PHOTOS_DELETED`, no file paths). An approved or waiting student is reset to `PENDING` and their upcoming `CONFIRMED` bookings are cancelled with a cancellation email; a `REVOKED` (rejected or stopped) or `EXPIRED` student keeps that status (Rule 5).
3. **Check.** In the api container run `python -m scripts.idcard_orphans` (below). Expected: 0, 0 and 0. Optionally confirm that `GET /api/v1/admin/users/{id}/id-card/front` now returns `404`.
4. **Tell** the student (in person, or by reply from sports@ahduni.edu.in):

   > Hello, your ID card photos were deleted today. Any bookings you had coming up were cancelled and you will get a separate email about them. Copies inside encrypted backups disappear within about 5 weeks. To book again you need to upload new photos and agree again. Regards, Sports Office, Ahmedabad University

5. **Record** the request date, completion date and who did it in the private deletion register (a sheet kept by the sports office). Never put photos, copies or forwarded requests containing ID images in it.

Rehearse this in UAT script A-07 (#104): the photo stream returns `404`, the files are gone from disk, an `audit_logs` row exists, and `idcard_orphans` reports 0 orphans.

## Ops check: stray and missing ID photo files

```
docker compose exec api python -m scripts.idcard_orphans
```

Read-only: it compares the files in `ID_CARD_STORAGE_DIR` with `users.id_card_front_path` / `id_card_back_path` (every role) and changes nothing on disk or in the database (its reads run in `READ ONLY` transactions). It prints three counts, each followed by at most 100 names (the count is always complete):

- **Orphan files (older than 1 hour):** photo files (`<2 hex>/<32 hex>.webp`) no row points to. Younger files may belong to an upload that has not committed yet.
- **Missing files:** stored paths with no regular file inside the storage directory (gone, or replaced by a symlink, which the app refuses to open).
- **Unexpected entries (not written by the app, never followed):** symlinks, folders that are not two-hex shards, folders inside a shard, and other files older than 1 hour (for example a `.tmp` left by a crash during an upload). A top-level `lost+found` is ignored. Names are printed escaped when they hold anything other than printable ASCII.

Output is file names (random tokens) and counts only, never a user id, name or email. Exit code 0 = clean, 1 = something found, 2 = `ID_CARD_STORAGE_DIR` is absent or not a directory (for example the volume is not mounted in that container), or an argument was given.

It is safe to run while students upload and staff delete photos: the stored paths are read before and after the files are listed, each in its own short transaction (the app role ends a transaction left idle for 30 s), a path is reported missing only when both reads hold it, a file referenced by either read is never an orphan, and files or folders deleted during the listing are skipped. It never follows a symlink, so nothing outside the storage directory is listed. Memory and time grow with the number of files (two sets of paths); at V1's scale (a few thousand students, two photos each) it takes seconds.

Orphans are deleted automatically by the worker's daily ID card orphan sweep (`sweep_orphan_id_cards`, 00:05 IST, #119), so the expected result is 0, 0 and 0. Run it monthly (runbook, #105) and after each deletion request. An orphan older than a day means the sweep is failing (check #81). Unexpected entries are never removed automatically: an operator looks at them.

## Personal data breach steps

1. Contain it (revoke the leaked access or credential, stop the leak).
2. Tell the University's IT team and its legal / data protection office at once (the Sports Office, sports@ahduni.edu.in, knows whom to call; the interim `PRIVACY_CONTACT_EMAIL` in `deploy/gcp/production.env` is the Super admin's address).
3. Under the DPDP Rules the Data Protection Board of India must be told without delay, with a detailed report within 72 hours, and affected people must be told. The University's legal office confirms who files it.
4. Write down what happened, what data, and what was done. Linked from the runbook (#105).

## Questions for the University's legal office (with answers)

| # | Question | Answer |
|---|---|---|
| 1 | The University's contact for the notice (a role address) | **Settled 21 Dec 2026:** sports@ahduni.edu.in, then the University's Grievance Redressal procedure (decision 3). |
| 2 | ~~Students under 18: is verifiable parental consent required?~~ | **Withdrawn 21 Dec 2026:** every user is over 18 (decision 4). |
| 3 | Should the notice also be offered in Hindi and Gujarati (s.5(3))? | Not for V1 (F5); the legal office may say otherwise. |
| 4 | Approval of the notice text (and of the terms, version `2026-12-21`) | Open: names and date to record here once given. |
