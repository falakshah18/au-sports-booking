# UAT script: Reception admin (R-01 to R-07)

Participants: 1-2 front desk staff. Plan and rules: [README.md](./README.md). Record problems in [findings.md](./findings.md).

How to fill in: PASS or FAIL in pass/fail (starts as PENDING), the device, and notes. `[needs #NNN]` means the step depends on a pull request not on `main` yet. The staff Home, Today, History, setup and block screens are connected to the real API by #241, #242 and #243, which are not merged yet.

| ID | Task in plain words | Expected result | Pass/fail | Notes | Device |
|---|---|---|---|---|---|
| R-01 | Sign in and look at Home. | You land on Home and see "Needs you now" with cards for IDs waiting, games starting soon and upcoming blocks. | PENDING | [needs #242] | |
| R-02 | In ID checks: approve one with the A key, reject one with a reason and check the preview, then select 3 and approve them at once. Observer times each approval. | Approve works from the keyboard. Rejecting needs a reason (blurry or dark photo; not an AU ID card; name doesn't match; programme/year doesn't match; or other with a short message) and shows the student's view first. The multi-approve button shows the count. Record seconds per ID in [findings.md](./findings.md). | PENDING | Seconds per ID: | |
| R-03 | Correct a student's programme or year, and extend an expiry. | The change saves. The new expiry shows in the student's Profile. | PENDING | [needs #219] | |
| R-04 | In Today, open a roster. Check that No-show appears only 10 minutes after the start. Mark a no-show, then undo. Cancel one player with a reason. | No-show button appears from 10 minutes after the start (message otherwise: "You can mark a no-show from ..."). Marking frees that spot, Undo works while the slot is running. A player cancelled with a reason gets the email. | PENDING | [needs #229, #227, #242] | |
| R-05 | Use Block courts. Then check the menu for Booking rules, Staff & roles and Activity log, and type `/admin/settings` in the address bar. | Block courts works for Reception admin (#72). The three other pages are not in the menu, and `/admin/settings` shows "You don't have access to this page." | PENDING | [needs #232, #235] for blocks. | |
| R-06 | In History, filter and download both CSV and Excel. | The filter narrows the list. Both files download and open. | PENDING | [needs #233, #243] | |
| R-07 | On a phone: do ID checks one at a time, use Today Now/Next/Later and the bottom sheet. | One-at-a-time ID check works. Today groups games as Now, Next and Later, and tapping a game opens the bottom sheet with its players. | PENDING | Staff phone. [needs #242] | |
