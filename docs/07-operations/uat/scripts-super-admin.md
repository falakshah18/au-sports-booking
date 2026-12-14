# UAT script: Super admin (A-01 to A-09), emails and Help

Participant: the sports office manager. Plan and rules: [README.md](./README.md). Record problems in [findings.md](./findings.md).

How to fill in: PASS or FAIL in pass/fail (starts as PENDING), the device, and notes. `[needs #NNN]` means the step depends on a pull request not on `main` yet. The setup screens (Courts & spots, Programmes, Staff & roles, Booking rules, Block courts) are connected to the real API by #241, not merged yet.

| ID | Task in plain words | Expected result | Pass/fail | Notes | Device |
|---|---|---|---|---|---|
| A-01 | Add staff: View only is pre-selected, add a Reception admin; granting Super admin asks again. Change a role. Try to remove yourself as the last Super admin. | The Super admin choice asks once more and says what the person can change. Removing the last Super admin is refused. | PENDING | [needs #241] | |
| A-02 | In Courts & spots add a new sport and a new court. Then use **Permanently retire court** on a court that has bookings. | New items appear. The retire warning popup says it is permanent and shows how many bookings will be cancelled. After confirming, the affected students get the cancellation email. V1 books whole courts (capacity 1) with no capacity control (#153). | PENDING | [needs #241] | |
| A-03 | Add a programme. | It appears in the programme list students pick from. | PENDING | [needs #241] | |
| A-04 | In Booking rules change the daily quota and the renewal period (picked from a list). | The save bar appears. The change takes effect (for example S-06 shows the new limit). | PENDING | [needs #241] | |
| A-05 | In Block courts make a one-off block and a weekly repeating block. | The clash check shows how many bookings and students are affected. After confirming, the affected students are emailed with the block reason. | PENDING | [needs #232, #235] | |
| A-06 | Open the Activity log. | It shows everything done in A-01 to A-05 with before and after. | PENDING | [needs #243] | |
| A-07 | Rehearse deleting a student's ID photos using the procedure document. Use a test student, not a real request. | The procedure is followed step by step. The student's ID photos are deleted, access goes back to waiting, upcoming bookings are cancelled with an email, and the deletion is recorded in the private deletion register. | PENDING | Procedure: `docs/07-operations/privacy-and-data.md` (PR #244). Feature: [needs #214, #244] | |
| A-08 | Remove Reception admin from "who approves IDs", then restore it. | The Reception admin loses ID checks on their next click. After restoring, they have them again. | PENDING | [needs #241] | |
| A-09 | Edit and publish the rules & regulations. | A student sees them again at their next sign-in (see S-14). | PENDING | The app calls them Terms and conditions. [needs #241] | |
| E-01 | Check the "ID approved" email. | Arrives from the team's temporary Gmail sender (#145). Says "please don't reply, visit the sports office" until the office gives an inbox it reads (#76). Reads well in Gmail web and the Gmail app. Its links work. | PENDING | Preview command: [booking-engine.md](../../03-architecture/booking-engine.md) (#76, #77). | |
| E-02 | Check the "ID rejected / access revoked" email. | Same checks as E-01. | PENDING | | |
| E-03 | Check the "access expiring" reminder email. | Same checks as E-01. | PENDING | | |
| E-04 | Check the "booking cancelled by the office" email. | Same checks as E-01. | PENDING | Triggered by A-02, A-05 or R-04. | |
| H-01 | Staff read Help & how-to and say whether it answered their questions. | The guides answer the staff's questions. Note the questions they could not answer. | PENDING | [needs #240] Wording review of the guides is also pending, see README. | |
