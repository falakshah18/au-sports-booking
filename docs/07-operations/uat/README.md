# User acceptance testing (UAT) with the sports office

Plan for issue #104. Nothing here records a result: every pass/fail cell in the scripts is `PENDING` until a participant fills it in during a session, and the sign-off block at the end stays empty until the sports office manager signs it.

Dates and names are **provisional** (decision F8 of 13 Dec 2026, Falak: agree dates and participants with the sports office now, tied to the hosting decision). Hosting was decided on 17 Dec 2026 (ADR-013) and the app is live since 18 Dec 2026 ([LAUNCH_CHECKLIST.md](../../LAUNCH_CHECKLIST.md#status-18-dec-2026)), so hosting no longer blocks UAT; it is not scheduled yet (decision of 17 Dec 2026, #104, now in #296). Every value we cannot know yet is written `{{TO_CONFIRM: ...}}` so it can be found with `grep -rn "TO_CONFIRM" docs/07-operations/uat`.

Codes such as A3, F6, G30, H23 or R3 name the product decisions of 12-14 Dec 2026, the same codes used in [business-rules.md](../../01-product/business-rules.md); where they differ, the 14 Dec decisions (H, R) win, and the decisions of 18 Dec 2026 (rules before the ID photos, no bulk reject, Sports & courts for Super admins) win over both ([ADR-014](../../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)). Every expected result follows those decisions and was checked against the code of PR #301 (branch `feat/dec-18-decisions-terms-courts`) on 18 Dec 2026.

## Files

| File | What it is |
|---|---|
| [scripts-student.md](./scripts-student.md) | S-01 to S-17 (S-17, the privacy notice change, added 22 Dec 2026) |
| [scripts-admin.md](./scripts-admin.md) | AD-01 to AD-09 (AD-09, the privacy notice, added 22 Dec 2026) |
| [scripts-super-admin.md](./scripts-super-admin.md) | A-01 to A-10 (A-03 and A-08 removed 14 Dec 2026; A-02 is Sports & courts again since 18 Dec 2026; A-10, the privacy notice, added 22 Dec 2026), E-01 to E-04 (emails) |
| [findings.md](./findings.md) | Findings log, `[UAT]` issue convention, and the timing records |

## Where and with what

- Environment: the production setup at https://sportsbooking-ahduni.web.app (live since 18 Dec 2026, #296), real Google sign-in with University (`@ahduni.edu.in`) accounts, real emails from the sender set in `SMTP_FROM` (an `@ahduni.edu.in` mailbox in production, [ADR-013](../../05-decisions/ADR-013-firebase-hosting-cloud-run.md) and #297; since 18 Dec 2026 a developer's own `@ahduni.edu.in` mailbox, to be replaced by a shared sports office mailbox before handover; the temporary Gmail sender of decision A1, #82 and #145 is no longer planned). Emails from a non-AU sender may land in spam: check the spam folder too (#154). Every email says "Please don't reply to this email. Visit the sports office if you need help." until the sports office gives an inbox it reads (F6).
- **Deployed:** the app is served over HTTPS on Firebase Hosting + Cloud Run + Cloud SQL (ADR-013) since 18 Dec 2026 ([deploy/gcp/README.md](../../../deploy/gcp/README.md), #296). Still to check before session 1: a test email landing in the inbox, not spam (#297).
- Everything created during UAT is removed by the pre-launch reset in the launch runbook (#105). Tell every participant they will upload their ID photos again after launch.
- Version under test: the app has no `APP_VERSION` setting, so in these documents `APP_VERSION` means the 12-character commit id that `deploy/gcp/deploy.sh` tags the backend image with (`git rev-parse --short=12 HEAD`; it is the image tag of the running Cloud Run revision). Write it at the top of each session sheet.

## Participants

| Role | Number | Name | Contact |
|---|---|---|---|
| Sports office manager (Super admin, also signs off) | 1 | `{{TO_CONFIRM: sports office manager name}}` | `{{TO_CONFIRM: contact}}` |
| Front desk staff (Admin) | 1-2 | `{{TO_CONFIRM: front desk name(s)}}` | `{{TO_CONFIRM: contact}}` |
| Students, across years, plus at least one faculty or staff member who plays | 8-10 | `{{TO_CONFIRM: student list kept by the sports office, not in this repo}}` | `{{TO_CONFIRM: contact}}` |
| Dev team: facilitator and observer | 2 | `{{TO_CONFIRM: facilitator and observer}}` | `{{TO_CONFIRM: contact}}` |

Do not put student names or emails in this repository. Keep that list in the sports office's own sheet.

Faculty and staff who play use the same student flow (decision R7): they sign in, send a current Ahmedabad University ID card and renew every 6 months like everyone else. There is no separate faculty path in V1.

Every user is over 18 (product owner, 21 Dec 2026, [ADR-019](../../05-decisions/ADR-019-privacy-notice-in-app.md)), so there is no age rule for participants.

## Dates

| Step | Provisional date |
|---|---|
| Hosting chosen and app live over HTTPS (#112, #296) | Done: chosen 17 Dec 2026 (ADR-013), live 18 Dec 2026 |
| Setup with the Super admin | `{{TO_CONFIRM: date}}` |
| Session 1 (about 90 min) | `{{TO_CONFIRM: date and time}}` |
| Session 2 (about 90 min) | `{{TO_CONFIRM: date and time}}` |
| Free use with feedback form (3-5 days) | `{{TO_CONFIRM: start and end date}}` |
| Fix-and-retest round | `{{TO_CONFIRM: date}}` |
| Sign-off meeting | `{{TO_CONFIRM: date}}` |

If hosting slips, every date moves with it.

## Setup before session 1

Done by the dev team with the Super admin:

1. The first Super admins (the sports office manager and one named deputy, decision F2) sign in through `SUPER_ADMIN_EMAILS` (#33; in production it is set in `deploy/gcp/production.env`). The addresses live only in production config, never in this repository (decision of 17 Dec 2026); a developer is the interim Super admin until they are added. Add the other staff on Staff & roles.
2. Get the real sports and courts entered. A Super admin adds each sport and its number of courts on Sports & courts (More menu; decision of 18 Dec 2026, [open items](../../06-open-items.md) item 21); only a Super admin can, an Admin cannot. Every court is a whole court: one booking takes the court (G30, #153). No placeholder courts: production starts empty.
3. Check Booking rules: "Approved access lasts" is 6 months (ADR-012). Both staff roles approve IDs.
4. Check the privacy notice wording is approved by the Sports Office and the University's legal office and published by a Super admin on Privacy notice (#103, [open items](../../06-open-items.md) item 39) before students upload real ID photos.
5. Confirm the sender of the four emails (E-01 to E-04). Their wording was approved by the project owner on 17 Dec 2026 with the preview command in [booking-engine.md](../../03-architecture/booking-engine.md) (#77), so the sports office only reads them in the sessions.
6. Prepare one test student account whose access has ended, for the renewal step S-15. `{{TO_CONFIRM: how the dev team prepares an expired test account on the UAT setup}}`

## Devices

Cover every script on at least one phone and one desktop.

| Device | Used for |
|---|---|
| Android phone, Chrome | Students; at least one run of S-01 to S-15 |
| iPhone, Safari | Students; at least one HEIC camera photo in S-02 |
| Desk PC | Admin, Super admin, student desktop board |
| One staff phone | AD-07 |

Write the device in each row of the scripts (the column is there for that).

## Sessions

- Session 1 (about 90 min): onboarding and renewal (S-01 to S-04, S-14 to S-16, AD-01 to AD-03, A-01, A-02), booking (S-05 to S-13).
- Session 2 (about 90 min): Today and cancelling a booking (AD-04, AD-07), blocks (AD-05, A-05), rules, courts and the privacy notice (A-02, A-04, A-09, A-10, AD-09), staff and history (AD-06, AD-08, A-01, A-06), emails (E-01 to E-04), A-07 rehearsal. S-17 follows A-10 only when a real approved notice change is published, or on a separate test setup (never publish test wording on the live site).
- Then 3-5 days of free use. Participants send feedback with the form below.
- A team member observes and notes where people hesitate. Help only when someone is stuck, and write down that help was given.

## How to report a problem

- During a session: tell the observer, who writes it into [findings.md](./findings.md).
- During free use: fill in the feedback form `{{TO_CONFIRM: feedback form link}}` or send the details to `{{TO_CONFIRM: UAT contact for feedback}}`. Say the script ID if there is one, what you did, what you expected and what happened, and on which device.
- Screenshots: crop out names, emails, ID photos and student numbers. If a screenshot cannot be made without personal data, describe it in words instead.

## Severity and priority

Each finding becomes a GitHub issue titled `[UAT] ...` with the normal labels (see [findings.md](./findings.md)).

| Priority | Meaning | What happens |
|---|---|---|
| `P0` | Launch blocker: wrong data, cannot book or approve, security or privacy problem | Fix, then retest. Launch waits. |
| `P1` | Fix before launch | Fix and retest, or the sports office manager accepts it in writing |
| `P2` | Fix after launch | Scheduled after launch |
| `P3` | Idea | Backlog |

## Privacy rules for UAT

- Participants use their own University accounts. Their ID photos are real personal data: explain this before session 1, keep the data only until the pre-launch reset (#105), and keep photos and names out of findings and screenshots.
- Emails go only to participants. No messages to other students during UAT.
- The privacy notice and consent text come from #103 (see the pending steps).
- Tell participants how long the app keeps data after launch: all of a student's personal data is deleted 6 months after their access ends (expired or stopped, with no renewal); bookings and the activity log stay, linked to an anonymous user. Students who were never approved are deleted 6 months after their last upload or rejection. ID photos can be deleted earlier on request (decisions A2, G28, G29; the daily job is on `main`, #151). UAT data does not wait for this: the pre-launch reset removes it.

## Marking steps that depend on unmerged work

A step marked `[needs #NNN]` depends on a pull request that was not merged into `main` when this plan was last checked (no step carries the mark now, see below), so its expected result follows the decisions and that PR, not `main`. Remove the mark once the PR is merged and the step has been re-read against `main`. Do not start a script step marked this way until its PR is in the deployed version.

A step marked `[not built yet: ...]` follows a decision that no pull request implements yet. Run it anyway: what the app does today is noted in the step, and the difference is a finding.

Checked against the code of PR #301 on 18 Dec 2026. Every pull request the scripts used to wait for is merged into `main` (#215, #219, #225, #227, #229, #241, #242, #243, #244, #250 and #262), as are self-cancel and grace undo (#224), block courts (#232, #235), ID photo deletion (#214), personal-data deletion after 6 months (#218), History and export (#233) and the accessibility audit (#251). The Help & how-to page (#240) was removed on 14 Dec 2026 (ADR-014), and the no-show steps (#229) went with the no-show concept. PR #301 (the 18 Dec decisions) was merged on 18 Dec 2026 too.

## Pending human steps from other work

These are not UAT scripts but must be done by people before or during UAT. Each is described in its own document; this plan only links to it.

| Step | Where it is described | Status |
|---|---|---|
| Deploy the app over HTTPS: Blaze plan, SMTP app password, OAuth client, first deploy (hosting itself is decided, ADR-013) | [deploy/gcp/README.md](../../../deploy/gcp/README.md), #296, #297 | DONE 18 Dec 2026 (test email to the inbox still to check, #297) |
| ~~Legal confirms whether parental consent is needed for students under 18~~ | Withdrawn 21 Dec 2026: every user is over 18 ([ADR-019](../../05-decisions/ADR-019-privacy-notice-in-app.md)) | N/A |
| ~~An official grievance contact~~ | Settled 21 Dec 2026: sports@ahduni.edu.in and the University's Grievance Redressal procedure, named in the notice ([privacy-and-data.md](../privacy-and-data.md), decision 3) | DONE |
| The Sports Office manager and the University's legal office approve the privacy notice, the consent text and the terms (version `2026-12-21`); a Super admin then publishes the notice (A-10) | #103, [privacy-and-data.md](../privacy-and-data.md) (decision F5), [open items](../../06-open-items.md) item 39 | **BLOCKER** for launch, PENDING |
| The Sports Office agrees to the photos of students shown in the app | [Photo credits](../../02-design/au-native/README.md#photo-credits), [open items](../../06-open-items.md) item 41 | **BLOCKER** for launch, PENDING |
| Add the sports office manager and deputy as Super admins and remove the interim developer Super admin | #33, now in #296 (decision F2; addresses supplied 17 Dec 2026, kept out of the repo) | PENDING |
| ~~The branding office approves the use of "Ahmedabad University" in the email sender name~~ | Not asked (product owner, 17 and 22 Dec 2026): the app and its emails say "Ahmedabad University Sports Booking" and the app uses the official logo ([ADR-020](../../05-decisions/ADR-020-official-logo-and-university-name.md)). Set the sender's display name to match (`SMTP_FROM`, [LAUNCH_CHECKLIST.md](../../LAUNCH_CHECKLIST.md)) | PENDING (the setting) |
| Rehearse the ID photo deletion procedure (script A-07) | [privacy-and-data.md](../privacy-and-data.md) | PENDING |
| Real-device checks on phones and desktops | [real-device-testing.md](../real-device-testing.md) | PENDING |
| Screen-reader check | [accessibility-audit.md](../../04-engineering/accessibility-audit.md) (#92) | PENDING |
| ~~Sports office reads the four emails with the preview command~~ Replaced 17 Dec 2026: the project owner approves the wording and approved it that day | [booking-engine.md](../../03-architecture/booking-engine.md), #76, #77 (decision F7, changed 17 Dec 2026) | DONE |

## Exit criteria

UAT is finished when all of these are true:

- [ ] Every script was run by its role on at least one phone and one desktop, and the results are recorded in the scripts.
- [ ] 0 open `P0` findings.
- [ ] Every `P1` is fixed and retested, or accepted in writing by the sports office manager (note where that written acceptance is kept).
- [ ] Repeat-booking time (S-13) and time per ID approval (AD-02) are recorded in [findings.md](./findings.md).
- [ ] The sign-off block below is filled in.

One fix-and-retest round is planned for every `P0` and `P1`.

## Sign-off

To be completed by the sports office manager after the exit criteria are met. Leave empty until then.

| Field | Value |
|---|---|
| Sports office manager (name) | |
| Date | |
| `APP_VERSION` tested | |
| Signature or written confirmation | |
