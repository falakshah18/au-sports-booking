# UAT script: Student (S-01 to S-14)

Participants: 8-10 students across programmes and years. Plan, dates and rules: [README.md](./README.md). Record problems in [findings.md](./findings.md).

How to fill in: write PASS or FAIL in the pass/fail column (it starts as PENDING), the phone or PC in the device column, and anything odd in notes. `[needs #NNN]` means the step depends on a pull request not on `main` yet (see the README).

Before you start: use your own AU Google account. Your ID photos are real personal data and are removed at the pre-launch reset; you will upload them again after launch. Keep names and photos out of screenshots.

| ID | Task in plain words | Expected result | Pass/fail | Notes | Device |
|---|---|---|---|---|---|
| S-01 | Sign in with your AU Google account. Then try a personal Gmail account. | The AU account signs in. The personal Gmail is refused with "Please sign in with your @ahduni.edu.in account." (auth.md, `DOMAIN_RESTRICTED`). | PENDING | | |
| S-02 | Fill in your details, add front and back photos of your ID (at least one iPhone HEIC camera photo), tick the consent, and send. | Photos upload, the consent box is required, and you land on the waiting screen. | PENDING | Privacy notice and consent wording: #103 / PR #244 | |
| S-03 | After a rejection, read the reason and upload new photos. | The screen shows the reason the approver chose, and you can re-upload and return to waiting. | PENDING | Needs a rejection from R-02 first. [needs #215] | |
| S-04 | After the approval email arrives, book a court. | Booking succeeds and "You're in!" shows. | PENDING | Approval email is E-01. | |
| S-05 | Tap Invite friends. A friend opens the link on their phone at the same slot. | The friend lands on that sport, date and slot. | PENDING | [needs #230] | |
| S-06 | Try a second booking in the same sport on the same day. | Other slots in that sport show "Limit reached". If you reach the booking anyway you see "You've used all your bookings for today." | PENDING | Quota is the Super admin's setting (A-04). | |
| S-07 | Book, then tap Undo within 3 minutes. Also book a walk-in after its slot has started, then undo within 3 minutes. | Undo cancels the booking and the spot is free again. A mid-slot spot is bookable again only if enough time is left (walk-in cutoff). | PENDING | [needs #224] | |
| S-08 | Cancel a booking from My bookings before the cutoff. Then try to cancel one after the cutoff. | Before the cutoff: "Cancel your spot?" sheet, "Yes, cancel my spot", spot freed, quota back. After it: the cancel is refused. | PENDING | [needs #224, #225] | |
| S-09 | Two students tap the last spot at the same moment. | One gets the booking. The other sees "Sorry, that spot just went." and stays on the same sport and date with the grid updated. | PENDING | Two people, two phones. | |
| S-10 | Look at a Closed slot. | The slot is closed and shows the block reason. | PENDING | Needs a block from R-05 or A-05. [needs #232] | |
| S-11 | Open Profile. | It shows the date your access ends and the rules. | PENDING | | |
| S-12 | Find the privacy notice from the sign-in screen and from the photo step. | The notice opens from both places. | PENDING | [needs #244] | |
| S-13 | Time a repeat booking: signed in already, book a court you have booked before. Observer uses a stopwatch. | Under 30 seconds from opening the app to "You're in!". Record the seconds in [findings.md](./findings.md). | PENDING | Seconds: | |
| S-14 | First sign-in: the rules and regulations show first and must be agreed to. Sign out and in again. | They show once before anything else, you must agree to continue, and they do not show again on the next sign-in. | PENDING | The app calls them Terms and conditions (`/terms`). They show again after A-09 publishes a new version. (#86) | |
