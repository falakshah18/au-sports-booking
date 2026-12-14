# Privacy and data handling

Owner: sports office (data fiduciary under the DPDP Act, 2023). Issue #103. Public notice: `/privacy` (`frontend/src/features/privacy/PrivacyPage.tsx`). Retention: [ADR-011](../05-decisions/ADR-011-data-retention.md), [business-rules Rule 5](../01-product/business-rules.md).

Every value that is not yet known is written `{{TO_CONFIRM: ...}}`. Find them all with `grep -rn "TO_CONFIRM" frontend/src docs`.

## Decisions (13 Dec 2026, Falak)

1. The grievance contact in the notice is AU's legal / data protection contact. Still needed from them: name and email.
2. Students under 18 (some first-years): assume the DPDP Rules' exemption for educational institutions covers this app. AU legal's answer in writing is still needed: `{{TO_CONFIRM: AU legal written answer on under-18 students}}`.
3. English only for V1.
4. The notice text is approved by the sports office manager plus AU legal: `{{TO_CONFIRM: approver names and approval date}}`. Notice version history is in git; `users.id_card_consent_at` plus that history shows which version each student agreed to.

Still needed from AU / the sports office:

| Item | Where it goes |
|---|---|
| Sports office request inbox address (same as `SMTP_REPLY_TO`; never the team's temporary Gmail). `{{TO_CONFIRM: sports office request inbox address}}` | Notice, deletion reply template, `SMTP_REPLY_TO` |
| AU legal / data protection contact name and email | Notice, breach steps |
| How long `bookings` and `audit_logs` are kept (#109 open items 16, 17) | Notice, retention column below |
| Notice approval and effective date | Notice header |

## Data inventory

| What | Source | Purpose | Where stored | Who can see it | Retention | How it is deleted |
|---|---|---|---|---|---|---|
| Google name, AU email | Google sign-in | Know who books | `users` | Staff roles (all) | 6 months after access ends (ADR-011, job #151) | Retention job |
| Programme, admission year, graduation year | Student, checked by approver | Check against the ID card | `users` | Staff roles (all) | Same | Same |
| ID card photos (front, back) | Student upload (`POST /me/onboarding`) | Confirm identity | WebP files on the private volume `ID_CARD_STORAGE_DIR`; DB keeps only the random relative path | ID approvers only (`id_approver_roles`), via `GET /api/v1/admin/users/{id}/id-card/{side}` | 6 months after access ends, or earlier on request | Retention job, or Super admin "Delete ID photos" (below) |
| `id_card_consent_at` | Consent tick on `/onboarding/photos` | Proof of consent | `users` | Staff roles | With the user row | Cleared when photos are deleted |
| Verification status, dates, approver | Staff action | Access control | `users` | Staff roles | With the user row | Retention job |
| Bookings (court, time, status incl. no-show, cancellation reason) | Student / staff | Run the courts | `bookings` | All staff roles incl. View only (History & export); students see counts only | Kept (not deleted, not anonymised: `{{TO_CONFIRM: booking record retention, #109}}`) | Not deleted |
| `audit_logs` | System | Accountability | `audit_logs` | Super admins | Kept (`{{TO_CONFIRM: audit log retention, #109}}`) | Not deleted |
| `email_outbox` (address, template data) | System | Send emails | `email_outbox` | Nobody in the app | `SENT`/`FAILED` rows 90 days (`EMAIL_OUTBOX_RETENTION_DAYS`); the student's rows also go with the retention job | Daily worker job |
| App/access logs (`user_id`, IP) | Server | Run safely | Application logs | Operators | 30 days (#100) | Log rotation |
| Backups | System | Recovery | Encrypted, off-VM (#99) | Operators | About 5 weeks (#99) | Expire on their own |

Not collected: phone or enrolment numbers, location, analytics or advertising trackers. Fonts and icons are self-hosted (ADR-010). The only cookies are `au_session` and `csrf_token` (strictly necessary, so no cookie banner).

Third parties: Google only (sign-in, and email sent from the team's temporary Gmail account until AU provides a mailbox, #145).

## Consent

The checkbox on `/onboarding/photos` is unticked by default and reads word for word: "I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students." A link to `/privacy` opens in a new tab so chosen photos are not lost. The server refuses without `consent=true` (`400 INVALID_ONBOARDING`) and stores `id_card_consent_at`. Terms are accepted again at every renewal (Rule 5).

Withdrawing consent = the deletion procedure below; the student must upload photos again before booking.

## Procedure: delete a student's ID photos / withdraw consent

For a Super admin. Target: done within 7 days of the request.

1. **Request.** It must come by email from the student's own `@ahduni.edu.in` address to the sports office address `{{TO_CONFIRM: sports office request inbox address}}`. If it comes from elsewhere, reply asking them to write from their AU account. Until the office has this inbox, `SMTP_REPLY_TO` stays unset and app emails say "please don't reply, visit the sports office".
2. **Delete.** Open ID checks, find the student, press **Delete ID photos**. This calls `DELETE /api/v1/admin/users/{id}/id-card` (#44), which is audit-logged. An approved or waiting student is reset to `PENDING` and their upcoming `CONFIRMED` bookings are cancelled with a cancellation email; a rejected or expired student keeps that status (Rule 5).
3. **Check.** In the api container run `python -m scripts.idcard_orphans` (below). Expected: 0 orphans, 0 missing. Optionally confirm that `GET /api/v1/admin/users/{id}/id-card/front` now returns `404`.
4. **Reply** to the student:

   > Hello, your ID card photos were deleted today. Any bookings you had coming up were cancelled and you will get a separate email about them. Copies inside encrypted backups disappear within about 5 weeks. To book again you need to upload new photos and agree again. Regards, AU sports office

5. **Record** the request date, completion date and who did it in the private deletion register (a sheet kept by the sports office). Never put photos, copies or forwarded requests containing ID images in it.

Rehearse this in UAT script A-07 (#104): the photo stream returns `404`, the files are gone from disk, an `audit_logs` row exists, and `idcard_orphans` reports 0 orphans.

## Ops check: stray and missing ID photo files

```
docker compose exec api python -m scripts.idcard_orphans
```

Read-only: it compares the files in `ID_CARD_STORAGE_DIR` with `users.id_card_front_path` / `id_card_back_path`, lists orphan files older than 1 hour and stored paths with no file, and changes nothing. Output is file names (random tokens) and counts only. Exit code 0 = clean, 1 = something found. Orphans are deleted automatically by the worker's daily ID card orphan sweep (booking-engine.md section 6), so the expected result is 0 and 0. Run it monthly (runbook, #105) and after each deletion request. An orphan older than a day means the sweep is failing (check #81).

## Personal data breach steps

1. Contain it (revoke the leaked access or credential, stop the leak).
2. Tell AU IT and AU's legal / data protection contact `{{TO_CONFIRM: AU legal / data protection contact}}` at once.
3. Under the DPDP Rules the Data Protection Board of India must be told without delay, with a detailed report within 72 hours, and affected students must be told. AU legal confirms who files it.
4. Write down what happened, what data, and what was done. Linked from the runbook (#105).
