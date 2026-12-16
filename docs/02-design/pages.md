# Application Pages & Routes (React SPA)

> Routing via **React Router**; data via **TanStack Query**. Live pages poll every 10–15 s (no WebSockets). Page names are the plain-language labels users see. Screen IDs refer to the v2 wireframes ([wireframes.md](./wireframes.md)); the wireframes predate the sports office's decisions of 14 Dec 2026 ([ADR-013](../05-decisions/ADR-013-sports-office-feedback-dec-2026.md)), so where they differ this page wins. Components are in [components.md](./components.md).

## 1. Student Pages
| Route | Page name | Who lands here | Screens |
| :--- | :--- | :--- | :--- |
| `/login` | Sign in | Anyone signed out | S1 |
| `/onboarding/photos` | ID card photos | New students; rejected and expired students re-uploading | S3 |
| `/pending` | Waiting for approval | `PENDING` students who have sent their photos | S4 |
| `/rejected` | Photos not accepted | Students whose ID was rejected (`REVOKED`) | S11 |
| `/reverify` | Access ended — time to re-check your ID | `EXPIRED` students | S13 |
| `/terms` | Terms and conditions | Approved students who have not accepted the terms since their last approval or renewal | (no wireframe) |
| `/book` | Book a court (home) | Approved students | S5, S6, S7, S8 (mobile); SD1, SD2 (desktop) |
| `/my-bookings` | My bookings | Students | S9, S10 |
| `/profile` | Profile & rules | Students | S12 |

`/onboarding` and `/onboarding/details` redirect to `/onboarding/photos`. The old "Your details" step (S2: programme and admission year) was removed on 14 Dec 2026.

1. **`/login` — Sign in:** AU logo, one sentence on what the app does, and **Continue with Google** (`@ahduni.edu.in` only).
2. **`/onboarding/photos` — ID card photos:** the only onboarding step. Tips first (all 4 corners, text readable, no glare), front and back photo tiles with done / not-done states, client-side HEIC conversion and compression (if conversion fails, the server converts HEIC/HEIF itself), and the consent line: "I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students." Name and email come from Google. Staff never see onboarding.
3. **`/pending` — Waiting for approval:** timeline (Sent → Sports office checks, usually within 1 working day → You can book) and "We'll email you".
4. **`/rejected` — Photos not accepted:** quotes the staff reason, gives fix tips, and one button back to `/onboarding/photos`.
5. **`/reverify` — Access ended:** "Time to re-check your ID", the date access ended, that everyone renews their ID check every N months (the Booking rules period, `settings.verification_validity_months` on `GET /me`, 6 by default — [ADR-012](../05-decisions/ADR-012-six-month-renewal.md)), what happened to future bookings, and one button to `/onboarding/photos`.
6. **`/terms` — Terms and conditions:** "Before you book": the student's ID is approved, and the terms appear each time it is approved or renewed. Shows `settings.terms_text` (a scrollable box, split into paragraphs), the checkbox "I have read and agree to the terms and conditions" and the button **Accept and continue** (`POST /me/terms/accept`, then a session refresh moves the student to `/book`). Booking stays closed until then; the API refuses it with `403 TERMS_NOT_ACCEPTED`.
7. **`/book` — Book a court:** sport chips; the daily quota in words ("You can book 2 more today"); a hint ("Tap a free time to book the whole court for your group." — "Click" on desktop); mobile court cards with a 3-column time grid, desktop courts × times board with a right rail (my booking today and the **Colour key**). On mobile the Colour key sits under the board. Each time is Free, Booked, You booked, Closed (with the reason), Limit reached or Over. Past times folded under "Show earlier times". Tapping a free time opens "Book this court?" (sheet on mobile, dialog on desktop) with **Book the court**; success shows "You're in!" with Invite friends and a 3-minute Undo toast. If someone books the court while the student is confirming, "Sorry, someone just booked that court." and the grid refreshes in place. Polls ~15 s. The "Good to know" rules card was removed; the rules live on Profile.
   - **Old invite links:** `/book?sport=<id>&venue=<id>&start=<iso>` still opens that sport with the time highlighted (a signed-out visitor signs in first and comes back). New invites are picture cards, not links.
8. **`/my-bookings` — My bookings:** Upcoming / Past. Each booking shows sport, court and time, with Invite friends and **Cancel booking** (hidden when self-cancellation is off). Cancel asks "Cancel your 2:00 PM booking?" ("Yes, cancel it" / "Keep my booking") and confirms "Your 2:00 PM booking is cancelled."
9. **`/profile` — Profile & rules:** name, email, verification status and expiry date ("Your ID check is valid until …", then "Everyone renews their ID check every 6 months. We'll email you a reminder before yours ends.", with the period from `settings.verification_validity_months` on `GET /me`; 6 when it is missing or not a whole number from 1 to 60), the booking rules in plain sentences, and Sign out. No programme or admission year.

**Routing rules (students)**
- After sign-in a student goes to the first page that applies: `/onboarding/photos` → `/pending` / `/rejected` / `/reverify` → `/terms` → `/book`.
- Students who are not approved can still open `/book` to look at times, but cannot book; a banner links back to their status page.
- Students who open any `/admin/*` URL are sent to `/book`.

## 2. Staff Pages
Staff roles: **Super admin** and **Admin** ([permissions.md](../03-architecture/permissions.md)). An Admin can use every staff page except Booking rules. Staff do not book courts, do not upload IDs and never expire; after sign-in they land on `/admin`, and student pages send them there too. Pages a role can't use are **hidden** from its navigation; opening one by URL shows "You don't have access to this page" with a link to Home, and the API refuses the request.

| Route | Page name (nav label) | Super admin | Admin | Screens |
| :--- | :--- | :--- | :--- | :--- |
| `/admin` | Home | Yes | Yes | AD1, AD10, AM1 |
| `/admin/today` | Today | Yes | Yes | AD2, AM2, AM3 |
| `/admin/verifications` | ID checks | Yes | Yes | AD3, AM4, AM5, AM6 |
| `/admin/blocks` | Block courts | Yes | Yes | AD4, AM7, AM8, AM9 |
| `/admin/history` | History & export | Yes | Yes | AD9 |
| `/admin/staff` | Staff & roles | Yes | Yes (Admins only) | AD5, AD6 |
| `/admin/settings` | Booking rules | Yes | — | AD8 |
| `/admin/audit` | Activity log | Yes | Yes | (no wireframe yet) |
| `/admin/more` | More (mobile menu) | Yes | Yes | AM10 |

**Removed on 14 Dec 2026** ([ADR-013](../05-decisions/ADR-013-sports-office-feedback-dec-2026.md)): `/admin/venues` (Courts & spots, AD7, AM11), `/admin/programs` (Programmes) and `/admin/help` (Help & how-to). The View only screens (AD11, AM12) no longer apply.

**Navigation**
- **Desktop sidebar:** Home, Today, ID checks, Block courts, then a "More" group: History & export, Staff & roles, Booking rules (Super admin only), Activity log, Sign out.
- **Mobile bottom tabs (both roles):** Home, Today, IDs, Block, More. "More" opens `/admin/more`, which lists the remaining pages the role can see, plus Sign out.

1. **`/admin` — Home:** task-first. **"Needs you now"** cards, each with one button: IDs waiting, games starting soon, upcoming blocks. Then today's numbers as stat tiles, each with a plain-language subtitle: "Courts in use", "Bookings today", "Free times". The pending-ID count polls. The "New here?" hint was removed with the Help page.
2. **`/admin/today` — Today:** the live view of today's games (replaces the v1 `/admin/live`). Desktop: courts × hours board with the current hour labelled "Now"; a booked cell shows the booker's short name ("Aisha V."), with no player counts or bars; clicking a cell opens the panel. Mobile: Now / Next / Later tabs with a list of games; tapping a game opens the bottom sheet. The panel shows **Booked by** (name, initials, email) and **Cancel this booking…**, which needs a reason, sets `CANCELLED_BY_ADMIN`, restores quota and queues an email with that reason; a released in-progress court is re-offered only if `walk_in_cutoff_mins` remain. There are no no-show buttons. Polls ~10 s.
   - Not shown in the v2 wireframes: the optional manual booking on behalf of a student (PRD FR-15). If it is built, it belongs on this page as a secondary action.
3. **`/admin/verifications` — ID checks:** the waiting queue, one student at a time: both photos side by side with the student's name and email (no checklist, no programme or year), the date approval gives ("If approved, access lasts until 13 Jun 2027 (6 months from today)", with **Change** for a one-off date — ADR-012), "Approve ID" and "Reject…" (4 reasons with a preview of the message the student will read). Keyboard shortcuts A / R / → on desktop; the next student opens after approving. Mobile: Front / Back tabs, big Approve / Reject buttons kept apart, no swipe-to-approve. **Select several** (and **Select all**) shows photo thumbnails with checkboxes, then **Approve N** (with the date everyone approved can book until) or **Reject N…** (the reject sheet for all of them: "Reject 4 students", "Message for the students", "Each student will see"). A student who sent new photos since being looked at is named and skipped, while the rest go ahead. A searchable list of all students by status (Waiting, Approved, Rejected, Expired, Expiring soon) is used to set or extend the expiry date, revoke access (which cancels the student's confirmed bookings that have not ended, restores quotas, and emails them), and delete ID photos on the student's request (an approved or waiting student is reset to `PENDING` and sent back to onboarding — an approved student's confirmed bookings with `end_time > now_ist` are cancelled, quotas restored and cancellation emails queued; a rejected or expired student keeps that status and just loses the photos). The waiting queue only shows students whose photos are on file. Empty queue: "No IDs waiting — you're all caught up".
4. **`/admin/blocks` — Block courts:** list of upcoming, repeating and past blocks; edit a single block or the whole series; remove. **New block** asks three plain questions — which courts, when (start/end time, first day, repeat on weekdays until a date, at most ~6 months), and the reason students will see — then a clash check lists how many bookings and students will be cancelled and emailed before saving ("Block & cancel 5 bookings"); if the block overlaps another block on the same court, the check names it and saving is disabled until the time is changed. Mobile: 3-step wizard (courts → when → reason & check).
5. **`/admin/history` — History & export:** filterable, paginated booking history (student, sport, court, date, status) with per-student summaries (bookings, cancellations), monthly numbers (three tiles, no no-shows) and usage charts (totals, by court, hour and day of week, peak and quiet hours, court use %, active and new students), and **Download spreadsheet** (CSV / Excel `.xlsx`). No no-show status and no programme line.
6. **`/admin/staff` — Staff & roles:** staff list with role tags; change role or remove. **Add staff member** (AD6): AU email + role cards (role name, "Best for …", "Can …", "Can't …"); the button repeats the choice ("Add as Admin"); granting Super admin asks once more. A Super admin can do all of this for anyone. An Admin can add only Admins ("They join as an Admin…"), can't change roles ("Only a Super admin can change someone's role."), and can remove only Admins. The last Super admin can't be removed or demoted. Staff added here get their role on first Google sign-in.
7. **`/admin/settings` — Booking rules (Super admin only):** every rule written as a sentence with its value in a pill ("Each student can book up to [2 times] a day"). Under ID approval: "Approved access lasts [6 months]" (`verification_validity_months`, the same for everyone, after which they renew — ADR-012) and the reminder before access ends. A **Terms and conditions** section holds the text students accept after each approval (up to 20 000 characters, can't be blank; a placeholder until the sports office provides it). There is no no-show setting and no "who approves IDs" setting. A sticky save bar appears only when something has changed.
8. **`/admin/audit` — Activity log:** searchable log of every staff change — who, what, when, before and after — with date and person filters (the "What" action filter was removed). Older rows still read "Reception admin", "View only" and no-show actions.
9. **`/admin/more` — More:** mobile menu page with the "More" group links the role can see, plus Sign out. On desktop the same links are in the sidebar.

## 3. Route Changes
| Earlier route | Current route |
| :--- | :--- |
| `/onboarding` (v1) | `/onboarding/photos`, plus the `/pending`, `/rejected`, `/reverify` and `/terms` status pages |
| `/onboarding/details` (v2, removed 14 Dec 2026) | redirects to `/onboarding/photos` |
| `/admin/live` | `/admin/today` ("Today") |
| `/admin/analytics` | `/admin/history` ("History & export"; monthly charts moved here from Home) |
| `/admin/audit-logs` | `/admin/audit` ("Activity log") |
| `/admin/venues`, `/admin/programs`, `/admin/help` (v2, removed 14 Dec 2026) | — (not found) |

Role changes move from ID checks to Staff & roles. These are page routes only; API paths are listed in [api-design.md](../03-architecture/api-design.md).
