# Real-device test kit

Issue #93. This is the plan and the recording sheet for testing on real phones and desktops. No device has been tested yet: every result below is PENDING. Do not fill a cell with anything you did not see yourself on that device.

## Before you start

- Google sign-in, Web Share and the clipboard API need HTTPS or `localhost`. Plain-HTTP LAN addresses (`http://192.168.x.x`) cannot test them.
- The app is live on Firebase Hosting + Cloud Run (ADR-013) at https://sportsbooking-ahduni.web.app since 18 Dec 2026 ([deploy/gcp/README.md](../../deploy/gcp/README.md)); it is HTTPS, so Google sign-in, Web Share and the clipboard work there. It has no sample students or bookings (the development seed never runs in production), and there is no staging copy. For flows that need seeded data or the `AUTH_TEST_MODE` developer sign-in (#83), use a temporary HTTPS tunnel to a dev machine running the compose stack (any tunnel tool works). Write which one you used in the Notes column.
- Use a build with real API wiring (`VITE_USE_MOCKS=false`) and seeded data (the development seed, `python -m app.seed --dev`; production gets AU's 9 sports and 18 courts from its own seed, open item 21): at least two sports, a court with slots today, one approved student account, one new account that has not agreed to the rules yet, one staff account per role you test (Admin and Super admin).
- Prepare two sources of ID photos: a camera photo taken in the test, and a gallery photo. On iPhone the camera photo is HEIC.
- Have a second device (any phone or a laptop) signed in as a different student for the SLOT_FULL test.
- Clear site data (cookies, storage, service workers) before each device's first flow.

## Device matrix

| # | Device | OS | Browser | Tester | Date | Build / URL | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Low-end Android, 2 to 3 GB RAM | | Chrome | | | | PENDING |
| D2 | Mid-range Samsung | | Chrome | | | | PENDING |
| D3 | Mid-range Samsung (same phone as D2) | | Samsung Internet | | | | PENDING |
| D4 | iPhone SE or older iPhone | iOS 17 or later | Safari | | | | PENDING |
| D5 | Recent iPhone | | Safari | | | | PENDING |
| D6 | Front desk PC, 1366x768 at 125 % scaling | Windows | Chrome | | | | PENDING |
| D7 | Front desk PC (same PC as D6) | Windows | Edge | | | | PENDING |
| D8 | Desktop | any | Firefox | | | | PENDING |

Fill in OS version, browser version and the tester when you start. Result is PENDING until every scenario row for that device is PASS, FAIL or N/A (with a reason).

## Scenarios

Each scenario has an ID. Phones run all scenarios marked P; desktops run those marked D. Do each on its own, in order within a flow.

| ID | Scenario | P | D |
| --- | --- | --- | --- |
| S1 | Google sign-in | yes | yes |
| S2 | Rules, then onboarding with a camera photo | yes | no |
| S3 | Rules, then onboarding with a gallery photo | yes | yes |
| S4 | Book a slot, then Undo | yes | yes |
| S5 | SLOT_FULL when a second device takes the same court | yes | yes |
| S6 | Invite friends | yes (share sheet) | yes (copy link) |
| S7 | Cancel from My bookings | yes | yes |
| S8 | Today: cancel a booking with a reason | yes | yes |
| S9 | ID checks: Front and Back tabs, approve, reject, select several and approve | yes | yes |
| S10 | Block courts: three-step wizard | yes | yes |
| S11 | Rotate the screen on Book, Today and ID checks | yes | no |
| S12 | Safe areas (notch and home bar) | yes | no |
| S13 | Slow 4G | yes | yes |
| S14 | Back button while a sheet is open | yes | yes |
| S15 | Polling stops in a background tab | yes | yes |
| S16 | Install to the home screen, open offline, then update to a new version | yes | yes (install from the address bar) |

## Step-by-step scripts

For every step, "Expected" is what must happen. If it does not, record a FAIL with the step number.

### S1 Google sign-in

1. Open the HTTPS URL in a fresh browser profile. Expected: `/login` shows with the Google button and no horizontal scrolling.
2. Tap Sign in with Google and pick the test account. Expected: you land on the right screen for the account (onboarding, status page, or Book).
3. Reload. Expected: you stay signed in.
4. Sign out and sign in again. Expected: the same landing screen.

### S2 Rules, then onboarding with a camera photo (phones, HEIC on iPhone)

1. Sign in with the new-account user. Expected: the terms and conditions page opens first, before any photo step. Tick "I have read and agree to the terms and conditions and the privacy notice." and press Agree and continue. Expected: the tick and the button are easy to hit and the photos page opens.
2. On the photos step choose the Front photo, then Take photo, and take a picture of the ID card. Expected: preview appears within about 3 seconds; on iPhone a HEIC photo is accepted without an error (production sends one of 5 MB or less as it is and the server converts it; a bigger one is turned into a JPEG in the browser, which works where it reads HEIC itself, as Safari does).
3. Repeat for the Back photo. Expected: both previews show, each under the upload size limit.
4. Tick the photo consent box, open the privacy notice (it opens in a new tab), come back. Expected: the chosen photos and the tick are kept.
5. Submit. Expected: you reach the Pending screen. Note how long the submit took.

### S3 Onboarding with a gallery photo

Same as S2 (the rules come first on a new account; use a second new account) but choose Photo library or Choose file for both sides. Expected: same results; a very large photo is compressed rather than rejected.

### S4 Book a slot, then Undo

1. Sign in as the approved student. Open Book, pick a sport, a venue and a slot. Expected: the slot grid shows within 1 second on Wi-Fi and the buttons are large enough to tap without mis-taps.
2. Book the slot. Expected: confirmation appears and the slot shows as yours.
3. Tap Undo within the grace period. Expected: the booking is removed and the slot is available again.

### S5 SLOT_FULL (a court taken by someone else)

1. On device A open a court and time that is available. Do not book yet.
2. On device B (second student) book that court and time.
3. On device A book the same court and time. Expected: a clear "Sorry, someone just booked that court." message, the grid refreshes, no stuck spinner.

### S6 Invite friends

1. After booking, tap Invite friends. Expected: a sheet opens with a picture card (sport, court, day and time, your first name). Phone: Share opens the system share sheet with the picture. Desktop: Copy message copies "Let's play ..." and the button reads Copied; Save image downloads the card.
2. Open an old-style link `/book?sport=<id>&venue=<id>&start=<iso>` on another device. Expected: it opens `/book` on that sport and time.

### S7 Cancel from My bookings

1. Open My bookings, choose a booking, cancel it. Expected: a confirmation step, then the booking leaves the list. A booking inside the cutoff shows the rule instead of cancelling.

### S8 Today: cancel a booking (staff, phone)

1. Sign in as an Admin. Open Today and a booked court.
2. Choose cancel for the booking. Expected: a bottom sheet opens. Tap the reason field so the on-screen keyboard opens. Expected: the reason field and the Confirm button stay visible above the keyboard.
3. Submit with a reason. Expected: the booking is removed from the roster.

### S9 ID checks (staff, phone)

1. Open ID checks and a pending student. Expected: Front and Back tabs switch the photo without reloading.
2. Pinch to zoom a photo. Expected: it is readable.
3. Approve one student; reject another with a reason. Expected: both leave the queue.
4. Press Select several, tick two students and press Approve 2. Expected: the checkboxes are easy to tap and both leave the queue. There is no bulk reject.

### S10 Block courts wizard (staff, phone)

1. Open Block courts, start a block. Expected: three steps (what, when, review) with a visible progress indicator.
2. Go back a step and forward again. Expected: entered values are kept.
3. Finish. Expected: the block appears in the list; clash preview shows if bookings are affected.

### S11 Rotation

Rotate the phone on Book, Today and ID checks, both ways. Expected: no content cut off, no lost state, no horizontal scrolling, sheets stay usable.

### S12 Safe areas

On a phone with a notch or home bar, open Book and Today in portrait and landscape. Expected: the app bar is not under the notch; bottom navigation and sheet buttons are not under the home bar.

### S13 Slow 4G

Use the browser's network throttle (Chrome DevTools "Slow 4G" on desktop, or a real weak connection on a phone). Clear cache, open `/login` and then `/book`. Expected: a usable screen within about 5 seconds, loading indicators rather than a blank page. Record the seconds to usable. As staff, also open Today with all courts in use. Expected: the roster appears within about 5 seconds (the board is about 75 KB of JSON for 10 whole courts, target ~150 KB, decision E5). These timings are for this manual check only; CI never measures time.

### S14 Back button with a sheet open

As a student, open a sheet that closes on Back: "Book this court?" (tap an available time on Book a court), "Invite friends" (on "You're in!" or on a booking in My bookings) or "Cancel your … booking?" (from your bookings beside or under the board, on a tablet or desktop). Press the browser or system Back. Expected: the sheet closes and you stay on the page; a second Back leaves the page (on "You're in!", Back first returns to the board). Reload Book a court with a sheet open: the board shows, and the first Back leaves Book a court. After Back closes a sheet, press Forward: nothing opens, and a tab or link on the page still works (24 Dec 2026). On an iPhone or iPad in Safari, close a sheet opened from lower down the page: the page stays where it was (it jumped to the top before 24 Dec 2026). Staff sheets are not changed: on Today, Back with a game's booking details or "Cancel {name}'s booking?" open leaves the page.

### S15 Polling in a background tab

1. Open Book and leave it visible for 30 seconds with the browser developer tools Network tab open (desktop) or a second device taking bookings (phone).
2. Switch to another tab or app for 2 minutes. Expected: no `/slots` requests while hidden (desktop: check Network). On returning, the grid refreshes quickly.

### S16 Install, offline and update (ADR-015)

1. Open the sign-in page in the browser. Expected: about 4 seconds after the page opens a small install card appears at the bottom of the screen (an Install button and a ✕ in Chrome, Edge or Samsung Internet, once the browser offers installation, which Chrome may hold back until a tap and about 30 seconds on the page; one line "Tap Share, then Add to Home Screen." and a ✕ on an iPhone or iPad), about as tall as two lines of text plus padding (under 120px; under 150px on an iPhone), and the Google button and the whole help footer can be scrolled above it (23 Dec 2026); a brand-new visit shows no "A new version of the app is ready" message ([ADR-015](../05-decisions/ADR-015-installable-app-service-worker.md) addenda of 22 and 23 Dec 2026). Install from the card (or Chrome's menu, or Safari: Share, Add to Home Screen). Expected: it opens in its own window without the browser's address bar, with the AU Red icon, and the install card never shows inside it.
2. Close it, switch on airplane mode and open it again. Expected: the app opens (not the browser's offline page) and shows its own messages where data is needed, with "You're offline. Connect to the internet and try again." wherever a network error is reported; a page never opened before says "You're offline" with **Try again**. With Book a court already open, switch airplane mode on and try to book: it fails at once with the same message, and nothing is sent when the connection comes back (23 Dec 2026). While offline, Book says "You're offline — showing times from {time}. They update when you're back online." and sends no `/slots` polls. Switch airplane mode off: the data loads again.
3. With the app open, deploy a new version (or ask the developer to). Bring the app to the front again. Expected within a minute: a message "A new version of the app is ready" with a **Reload** button. Nothing reloads by itself. Tap Reload. Expected: "Reloading…", then the page reloads once and shows the new version; the message does not come back. If "The app didn't reload. Try again, or close the app and open it again." appears (after 10 seconds), record a failure.
4. Sign out, then check Settings, Site data (or DevTools, Application, Cache Storage): only `au-sports-…` with the app's own files; nothing from `/api/`.

## Results table (copy per device)

| Scenario | Result (PASS / FAIL / N/A / PENDING) | Seconds, if timed | Issue link | Notes |
| --- | --- | --- | --- | --- |
| S1 | PENDING | | | |
| S2 | PENDING | | | |
| S3 | PENDING | | | |
| S4 | PENDING | | | |
| S5 | PENDING | | | |
| S6 | PENDING | | | |
| S7 | PENDING | | | |
| S8 | PENDING | | | |
| S9 | PENDING | | | |
| S10 | PENDING | | | |
| S11 | PENDING | | | |
| S12 | PENDING | | | |
| S13 | PENDING | | | |
| S14 | PENDING | | | |
| S15 | PENDING | | | |
| S16 | PENDING | | | |

## Reporting a problem

Open a GitHub issue titled `[device] short description`, labelled `frontend` and `bug`, linked from the PR. Include:

- Device, OS version, browser and version, screen size and scaling.
- Scenario ID and step number.
- Expected and actual behaviour.
- A screenshot or screen recording.
- Whether it repeats, and the severity from the table below.
- For layout bugs on phones, the orientation and whether the keyboard was open.

## Severity

| Severity | Meaning | Example |
| --- | --- | --- |
| Blocker | A core flow cannot be completed, data is lost or wrong, or the app is unusable | Cannot sign in; booking button hidden under the keyboard; cancel confirms but nothing happens |
| Major | The flow works but with a clear defect or a bad workaround | Photo preview blank on one browser; sheet needs two Back presses |
| Minor | Cosmetic or rare, with an obvious workaround | Slight misalignment in landscape |

## Exit criteria

- Every device D1 to D8 has every applicable scenario recorded as PASS or N/A with a reason; none is PENDING.
- No Blocker or Major issue is open on any listed device. Each Blocker or Major found is either fixed and retested, or a linked P1 follow-up issue exists (for big ones) with the PR reviewer agreeing it does not block launch.
- Minor issues are filed and linked.
- Lighthouse and API timing results are recorded in [performance-budget.md](performance-budget.md).
- The device table and scenario results are pasted into the PR.
