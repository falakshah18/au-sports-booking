# Privacy and data handling

Owner: sports office (data fiduciary under the DPDP Act, 2023). Issue #103. Public notice: `/privacy` (`frontend/src/features/privacy/PrivacyPage.tsx`, works signed out and at every stage). Retention: [ADR-011](../05-decisions/ADR-011-data-retention.md), [business-rules Rule 5](../01-product/business-rules.md).

Every value that is not yet known is written `{{TO_CONFIRM: ...}}`. Find them all with `grep -rn "TO_CONFIRM" frontend/src docs`. While any marker is left in the notice, its version says "draft, not yet approved" (a frontend test checks), and the notice must not be published as approved.

## Decisions

From Falak (13 Dec 2026, F5, F6, F10) and Naman (14 Dec 2026, H5, R7, which override F5 where they differ), and the retention decisions A2, G28 and G29:

1. **English only for V1** (F5).
2. **Approval:** the notice text is approved by the sports office manager plus AU legal before launch: `{{TO_CONFIRM: approver names and approval date}}`. Notice version history is in git; `users.id_card_consent_at` and `users.terms_accepted_at` / `terms_version` plus that history show which version each student agreed to.
3. **Grievance contact** (H5, **changed 17 Dec 2026**): the 14 Dec decision was an official AU legal / privacy role address, never a person's own email. On 17 Dec 2026 the project owner decided that **for now (interim) the grievance contact is the Super admin's address**. This reverses the 14 Dec decision until AU legal gives an official address. The address is **configuration, never committed** (the repo is public): set `PRIVACY_CONTACT_EMAIL` in `deploy/gcp/production.env` for the live Firebase / Cloud Run deployment (`deploy.sh` stops without it, passes it to the api and worker, and builds the SPA with it as `VITE_PRIVACY_CONTACT_EMAIL`), or in the root `.env` for a Docker Compose stack (the compose file passes it to the SPA build). `/privacy` shows it as a mail link. It must be one plain address (`name@domain`, no display name; see the `PRIVACY_CONTACT_EMAIL` row in [security.md](../04-engineering/security.md)). The API **refuses to start in production** while it is empty, malformed or a placeholder, and `/privacy` shows a visible `TO_CONFIRM` "contact not configured" gap if a build lacks it or was given anything but one plain address. **Before launch it must be replaced by an official AU legal / privacy address** (see the launch blockers below).
4. **Students under 18** (H5): under-18 students are expected (17-year-old undergraduates). The notice has its own section "If you are under 18" and the consent block on `/onboarding/photos` points to it. We do **not** rely on the DPDP Rules' exemption for educational institutions. **Launch blocker:** AU legal must confirm in writing whether verifiable parental consent is required: `{{TO_CONFIRM: AU legal's written answer: must a parent or guardian also agree (verifiable parental consent) before a student under 18 sends ID card photos? Launch blocker}}`. The app does not ask for a date of birth, so if the answer is yes the app needs new work before launch (an age question and a parent or guardian consent step).
5. **Requests inbox** (F6): until the sports office gives an inbox it reads, app emails say "please don't reply, visit the sports office" and privacy requests are made **in person at the sports office**. That inbox then becomes `SMTP_REPLY_TO` and the privacy-request inbox: `{{TO_CONFIRM: the sports office's request inbox, an address the office reads (never the team's Gmail)}}`. Never the team's temporary Gmail.
6. **Retention** (A2, G28, G29): all of a person's personal data is deleted 6 months after their access ends (`EXPIRED`, or `REVOKED` with no renewal; a renewal before then cancels it); people never approved (`PENDING` or rejected with photos) are deleted 6 months after their last upload or rejection (or their last sign-in if they never sent photos); bookings and audit rows are kept but linked to an anonymised user (tombstone email, name and email removed from that user's audit details). Photos can be deleted earlier on request (#44, below).
7. **No phone number** is collected (F10). **Faculty and staff who play** use the same flow as students and re-verify every 6 months (R7), so the notice speaks to "students, faculty and staff who play".

Built: the daily `purge_expired_personal_data` job (03:15 IST, #151 via #218; [booking-engine.md](../03-architecture/booking-engine.md), [database.md](../03-architecture/database.md#retention)), the Super admin **Delete ID photos** action (`DELETE /api/v1/admin/users/{id}/id-card`, #44 via #214) and the daily ID card orphan sweep (#119 via #220). Staff, former staff who acted, and `SUPER_ADMIN_EMAILS` are never purged.

### Before the notice can be approved (launch blockers)

| Item | Status | Where it goes |
|---|---|---|
| AU legal's written answer on under-18 students (H5) | Open: launch blocker | Notice "If you are under 18", this doc |
| Grievance contact: interim is the Super admin's address in `PRIVACY_CONTACT_EMAIL` (17 Dec 2026); replace with an official AU legal / privacy address before launch | Interim set by config; official address open: launch blocker | Notice "Contact and complaints", breach steps |
| Sports office request inbox (`SMTP_REPLY_TO`) | Open (requests in person until then) | Notice, deletion procedure |
| Approval by the sports office manager and AU legal, effective date | Open | Notice header, decision 2 above |
| Request log retention 30 days (#100) and backups about 5 weeks (#99) | Log retention and the search-term exclusion are set by `deploy/gcp/setup.sh` (#313); backups (#99) not checked | The notice states both |

## Data inventory

| What | Source | Purpose | Where stored | Who can see it | Retention | How it is deleted |
|---|---|---|---|---|---|---|
| Google name, AU email | Google sign-in | Know who books | `users` | Staff roles (all) | 6 months after access ends; never approved: 6 months after the last upload or rejection (A2, G28, G29; job #151) | Retention job `purge_expired_personal_data` (anonymises the row: tombstone email `deleted-<id>@deleted.invalid`, name removed) |
| Programme, admission year, graduation year | No longer collected since 14 Dec 2026 (ADR-014); only values stored before then remain | Were checked against the ID card | `users` | Staff roles (all) | Same, deleted with the other personal data | Retention job |
| App files on the device | The app itself (ADR-015) | Open the app at once and offline | The browser's Cache Storage, kept by the service worker | The device's owner | Until the next version replaces them or the student clears site data | The worker deletes older versions; nothing personal is ever in it (no `/api/` response, no ID photo, no booking) |
| ID card photos (front, back) | Student upload (`POST /me/onboarding`) | Confirm identity | WebP files on the private volume `ID_CARD_STORAGE_DIR` (on Cloud Run a private Cloud Storage bucket mounted there, [ADR-013](../05-decisions/ADR-013-firebase-hosting-cloud-run.md)); DB keeps only the random relative path | Staff only (both roles, Super admin and Admin, hold `REVIEW_IDS`), via `GET /api/v1/admin/users/{id}/id-card/{side}` | Same, or earlier on request | Retention job, or staff "Delete ID photos" (below) |
| `id_card_consent_at` | Consent tick on `/onboarding/photos` | Proof of consent | `users` | Staff roles | With the photos | Cleared when photos are deleted |
| `terms_accepted_at`, `terms_version` (#150, #216) | Terms tick on `/terms`, before the ID photos every time, renewals included (ADR-014, 18 Dec 2026) | Proof the current terms were accepted | `users` | Staff roles | With the user row | Retention job |
| Verification status, `verified_until`, approver and date, `expiry_reminder_sent_at` | Staff action, daily jobs | Access control | `users` | Staff roles | With the user row | Retention job |
| Rejection or stop-access reason (code, message, date, who) | Staff action | Tell the student what to fix | `users` | The student; staff roles | With the user row | Retention job |
| `last_sign_in_at` | Sign-in | Staff & roles list, support | `users` | Staff roles | With the user row | Retention job |
| Bookings (court, time, status, cancellation reason) | Student / staff | Run the courts | `bookings` | Both staff roles (History & export); students see their own bookings only | Kept, linked to the anonymised user after deletion (G29) | Not deleted |
| `audit_logs` | System | Accountability | `audit_logs` | Both staff roles (Activity log) | Kept; the deleted user's name and email are removed from its details (G29, through a `SECURITY DEFINER` function, G36) | Not deleted |
| `email_outbox` (address, template data) | System | Send emails | `email_outbox` | Nobody in the app (both staff roles see failures in the Activity log, #81; only a Super admin can retry one) | `SENT`/`FAILED` rows 90 days (`EMAIL_OUTBOX_RETENTION_DAYS`); the person's rows also go with the retention job | Daily worker job |
| App/access logs (`user_id`, IP) | Server | Run safely | Application logs (Cloud Logging on Cloud Run); Cloud Run request-log entries with `?q=` are excluded by `deploy/gcp/setup.sh` (F-17) | Operators | 30 days (enforced by `deploy/gcp/setup.sh`, #100/#313) | Log rotation |
| Backups | System | Recovery | Cloud SQL daily backups (14 kept) and 7 days of point-in-time recovery, encrypted by Google ([deploy/gcp/setup.sh](../../deploy/gcp/setup.sh), ADR-013); the ID photo bucket has no separate backup | Operators | 14 days for the database (the notice still says about 5 weeks, #99, [open item 29](../06-open-items.md)); photos: see open item 29 (Cloud Storage soft delete) | Expire on their own |

Not collected: phone or enrolment numbers, date of birth, location, analytics or advertising trackers. Fonts and icons are self-hosted (ADR-010). The only cookies are `__session` and `csrf_token` (strictly necessary, so no cookie banner).

Third parties: Google only (sign-in, hosting on Firebase and Google Cloud, and email sent through Gmail's SMTP: from an `@ahduni.edu.in` mailbox in production, ADR-013, or the team's temporary Gmail account until it is ready, #145, #297).

`backend/tests/unit/test_privacy_notice.py` checks the notice against the code for the claims the backend decides: the 90-day email copies (`EMAIL_OUTBOX_RETENTION_DAYS`), the two cookies, photos only to staff, deletion and the activity log for staff, and no phone or date-of-birth column.

## Consent

The checkbox on `/onboarding/photos` is unticked by default and reads word for word: "I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students." Its description says how long the photos are kept (6 months after access ends, or after the last upload or rejection if never approved, or until a deletion request) and that students under 18 should read the notice's "If you are under 18" section first. Links to `/privacy` and `/privacy#under-18` open in a new tab so chosen photos are not lost. The send button stays enabled: pressing it without the tick shows "Tick the box to agree before you send your photos." under the box and moves focus there (an accessible alternative to a disabled button). The server refuses without `consent=true` (`400 INVALID_ONBOARDING`) and stores `id_card_consent_at`. The photo consent is separate from the terms tick (G27, #216); terms are accepted again at every renewal (Rule 5), including a renewal done at the desk (R6).

Withdrawing consent = the deletion procedure below; the student must upload photos again before booking.

## Procedure: delete a student's ID photos / withdraw consent

For a Super admin or an Admin (both roles hold `DELETE_ID_PHOTOS`; the request is usually handled by the Super admin). Target: done within 7 days of the request.

1. **Request.** Until the sports office has a request inbox (F6), the student asks **in person at the sports office** and shows their AU ID card; the staff member notes the request for a Super admin. Once the inbox exists, a request may also come by email from the student's own `@ahduni.edu.in` address to `{{TO_CONFIRM: the sports office's request inbox, an address the office reads (never the team's Gmail)}}`; if it comes from elsewhere, reply asking them to write from their AU account. Never use the team's Gmail for these requests.
2. **Delete.** Open ID checks, find the student, press **Delete ID photos**. This calls `DELETE /api/v1/admin/users/{id}/id-card` (#44), which is audit-logged (`ID_PHOTOS_DELETED`, no file paths). An approved or waiting student is reset to `PENDING` and their upcoming `CONFIRMED` bookings are cancelled with a cancellation email; a `REVOKED` (rejected or stopped) or `EXPIRED` student keeps that status (Rule 5).
3. **Check.** In the api container run `python -m scripts.idcard_orphans` (below). Expected: 0, 0 and 0. Optionally confirm that `GET /api/v1/admin/users/{id}/id-card/front` now returns `404`.
4. **Tell** the student (in person, or by reply once the inbox exists):

   > Hello, your ID card photos were deleted today. Any bookings you had coming up were cancelled and you will get a separate email about them. Copies inside encrypted backups disappear within about 5 weeks. To book again you need to upload new photos and agree again. Regards, AU sports office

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
2. Tell AU IT and AU's legal / data protection office at once (the address is `PRIVACY_CONTACT_EMAIL` in `deploy/gcp/production.env`, shown on `/privacy`: interim the Super admin, to become an official AU legal / privacy address before launch).
3. Under the DPDP Rules the Data Protection Board of India must be told without delay, with a detailed report within 72 hours, and affected people must be told. AU legal confirms who files it.
4. Write down what happened, what data, and what was done. Linked from the runbook (#105).

## Questions for AU legal / data protection (with answers)

| # | Question | Answer |
|---|---|---|
| 1 | AU's official legal / privacy email address for the notice (a role address) | Open. Interim (17 Dec 2026): the Super admin's address, set in `PRIVACY_CONTACT_EMAIL`; not committed. Needed before launch. |
| 2 | Students under 18 (some first-years): is verifiable parental consent required before they send ID card photos? (We do not rely on the educational-institution exemption, H5.) | `{{TO_CONFIRM: AU legal's written answer: must a parent or guardian also agree (verifiable parental consent) before a student under 18 sends ID card photos? Launch blocker}}` |
| 3 | Should the notice also be offered in Hindi and Gujarati (s.5(3))? | Not for V1 (F5); AU legal may say otherwise. |
| 4 | Approval of the notice text | `{{TO_CONFIRM: approver names and approval date}}` |
