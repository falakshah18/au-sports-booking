# User acceptance testing (UAT) with the sports office

Plan for issue #104. Nothing here records a result: every pass/fail cell in the scripts is `PENDING` until a participant fills it in during a session, and the sign-off block at the end stays empty until the sports office manager signs it.

Dates and names are **provisional** (decision of 13 Dec 2026, Falak: agree dates and participants with the sports office now, tied to the hosting decision, #112). Every value we cannot know yet is written `{{TO_CONFIRM: ...}}` so it can be found with `grep -rn "TO_CONFIRM" docs/07-operations/uat`.

## Files

| File | What it is |
|---|---|
| [scripts-student.md](./scripts-student.md) | S-01 to S-14 |
| [scripts-reception-admin.md](./scripts-reception-admin.md) | R-01 to R-07 |
| [scripts-super-admin.md](./scripts-super-admin.md) | A-01 to A-09, E-01 to E-04 (emails), H-01 (Help) |
| [scripts-view-only.md](./scripts-view-only.md) | V-01 to V-04 |
| [findings.md](./findings.md) | Findings log, `[UAT]` issue convention, and the timing records |

## Where and with what

- Environment: the production VM at `https://{{TO_CONFIRM: APP_HOST, #97/#98}}`, real Google sign-in with AU accounts, real emails from the team's temporary Gmail sender (#82, #145). UAT cannot start until hosting is chosen and the app is served over HTTPS (#112, #97, #98).
- Everything created during UAT is removed by the pre-launch reset in the launch runbook (#105). Tell every participant they will upload their ID photos again after launch.
- Version under test: write the `APP_VERSION` shown by the deployed app at the top of each session sheet. `{{TO_CONFIRM: where the deployed APP_VERSION can be read, decided in the launch runbook #105}}`.

## Participants

| Role | Number | Name | Contact |
|---|---|---|---|
| Sports office manager (Super admin, also signs off) | 1 | `{{TO_CONFIRM: sports office manager name}}` | `{{TO_CONFIRM: contact}}` |
| Front desk staff (Reception admin) | 1-2 | `{{TO_CONFIRM: front desk name(s)}}` | `{{TO_CONFIRM: contact}}` |
| Coach or warden (View only) | 1 | `{{TO_CONFIRM: coach or warden name}}` | `{{TO_CONFIRM: contact}}` |
| Students, across programmes and years | 8-10 | `{{TO_CONFIRM: student list kept by the sports office, not in this repo}}` | `{{TO_CONFIRM: contact}}` |
| Dev team: facilitator and observer | 2 | `{{TO_CONFIRM: facilitator and observer}}` | `{{TO_CONFIRM: contact}}` |

Do not put student names or emails in this repository. Keep that list in the sports office's own sheet.

## Dates

| Step | Provisional date |
|---|---|
| Hosting chosen and app live over HTTPS (#112, #97, #98) | `{{TO_CONFIRM: date}}` |
| Setup with the Super admin | `{{TO_CONFIRM: date}}` |
| Session 1 (about 90 min) | `{{TO_CONFIRM: date and time}}` |
| Session 2 (about 90 min) | `{{TO_CONFIRM: date and time}}` |
| Free use with feedback form (3-5 days) | `{{TO_CONFIRM: start and end date}}` |
| Fix-and-retest round | `{{TO_CONFIRM: date}}` |
| Sign-off meeting | `{{TO_CONFIRM: date}}` |

If hosting slips, every date moves with it.

## Setup before session 1

Done by the dev team with the Super admin:

1. First Super admin signs in through `SUPER_ADMIN_EMAILS` (#33). Add the other staff on Staff & roles.
2. Create the real courts. V1 books whole courts (capacity 1, no capacity control; #61, #152, #153), the sports, programmes and booking rules.
3. Check the privacy notice wording is approved (#103, see Pending human steps below) before students upload real ID photos.
4. Confirm the sender and wording of the four emails (E-01 to E-04) with the preview command in [booking-engine.md](../../03-architecture/booking-engine.md).

## Devices

Cover every script on at least one phone and one desktop.

| Device | Used for |
|---|---|
| Android phone, Chrome | Students; at least one run of S-01 to S-14 |
| iPhone, Safari | Students; at least one HEIC camera photo in S-02 |
| Desk PC | Reception admin, Super admin, View only, student desktop board |
| One staff phone | R-07, V-04 |

Write the device in each row of the scripts (the column is there for that).

## Sessions

- Session 1 (about 90 min): onboarding (S-01 to S-04, S-14, R-01 to R-03, A-01, A-08), booking (S-05 to S-13).
- Session 2 (about 90 min): Today and no-shows (R-04, R-07), blocks (R-05, A-05), rules and courts (A-02 to A-04, A-09), staff and history (R-06, V-01 to V-04, A-06), emails and help (E-01 to E-04, H-01), A-07 rehearsal.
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

- Participants use their own AU accounts. Their ID photos are real personal data: explain this before session 1, keep the data only until the pre-launch reset (#105), and keep photos and names out of findings and screenshots.
- Emails go only to participants. No messages to other students during UAT.
- The privacy notice and consent text come from #103 (see the pending steps).

## Marking steps that depend on unmerged work

A step marked `[needs #NNN]` depends on a pull request that was not merged into `main` when this plan was written, so its expected result could not be checked against `main`. Remove the mark once the PR is merged and the step has been re-read against `main`. Do not start a script step marked this way until its PR is in the deployed version.

## Pending human steps from other work

These are not UAT scripts but must be done by people before or during UAT. Each is described in its own document; this plan only links to it.

| Step | Where it is described | Status |
|---|---|---|
| Rehearse the ID photo deletion procedure (script A-07) | `docs/07-operations/privacy-and-data.md` (PR #244; link works once it is merged) | PENDING |
| Sports office reviews the wording of the staff Help & how-to guides | PR #240 (Help content, #94) | PENDING |
| Sports office approves the privacy notice and consent text | #103, PR #244 | PENDING |
| Real-device checks on phones and desktops | `docs/07-operations/real-device-testing.md` (PR #250) | PENDING |
| Screen-reader check | `docs/04-engineering/accessibility-audit.md` (PR #251) | PENDING |
| Sports office reads the four emails with the preview command | [booking-engine.md](../../03-architecture/booking-engine.md), #76, #77 | PENDING |

Replace "PR #NNN" with the file link once the PR is merged.

## Exit criteria

UAT is finished when all of these are true:

- [ ] Every script was run by its role on at least one phone and one desktop, and the results are recorded in the scripts.
- [ ] 0 open `P0` findings.
- [ ] Every `P1` is fixed and retested, or accepted in writing by the sports office manager (note where that written acceptance is kept).
- [ ] Repeat-booking time (S-13) and time per ID approval (R-02) are recorded in [findings.md](./findings.md).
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
