# UAT script: View only (V-01 to V-04)

Participant: 1 coach or warden. Plan and rules: [README.md](./README.md). Record problems in [findings.md](./findings.md).

How to fill in: PASS or FAIL in pass/fail (starts as PENDING), the device, and notes. `[needs #NNN]` means the step depends on a pull request not on `main` yet.

| ID | Task in plain words | Expected result | Pass/fail | Notes | Device |
|---|---|---|---|---|---|
| V-01 | Sign in and look at Home, Today and a game roster. | The gold "View only" tag and its sentence show: "You can view bookings and reports but can't make changes. Ask a Super admin if something needs fixing." Home, Today and rosters have no action buttons (no No-show, no cancel). | PENDING | [needs #242] | |
| V-02 | Open History & export, look at it and download it. | You can view and download ("Download spreadsheet" for CSV, and "Download Excel"). | PENDING | CSV is on `main`. Excel button: [needs #243] | |
| V-03 | Type the addresses for ID checks (`/admin/verifications`), Block courts (`/admin/blocks`) and Booking rules (`/admin/settings`). | None of them opens. You see "You don't have access to this page". | PENDING | | |
| V-04 | On a phone, check the tabs. | Bottom tabs are Home, Today, History, More. | PENDING | Staff phone. | |
