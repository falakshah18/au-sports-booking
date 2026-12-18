# User Flows

> Updated for the sports office's decisions of 14 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)): whole-court bookings, no no-shows, two staff roles (Super admin, Admin), no programme or year; and of 18 Dec 2026: terms and conditions accepted before the ID photos, every time, no bulk rejection, only Super admins publish the rules, and a Super-admin Sports & courts page (Flows 9 and 10).

## Flow 1: First-Time Student Registration & Approval
1. Student signs in with their `@ahduni.edu.in` Google account.
2. FastAPI creates a `User` record (`status = PENDING`, `full_name` from Google OAuth) and routes the student to the rules gate (`/terms`), then to `/onboarding/photos`. Staff skip onboarding: an email listed in `SUPER_ADMIN_EMAILS` becomes `super_admin`, and an email already added on Staff & roles gets the role chosen there (Flow 7).
3. **The rules come first** (decided 18 Dec 2026): the student reads the current **terms and conditions** (`/terms`: the booking rules and sports rules, a link to the privacy notice), ticks "I have read and agree to the terms and conditions" and taps **Agree and continue**; the photo step opens only after that (`POST /me/onboarding` is `403 TERMS_NOT_ACCEPTED` until then). Then onboarding is one step: the student uploads **Front & Back photos of their AU ID card** (after short photo tips) and ticks the storage consent. Name and email come from Google. Programme and admission year are not asked for. No phone number is asked for (decided 13 Dec 2026). There is no enrollment-number input. Faculty and staff use the same flow. The server converts the photos to compressed WebP.
4. The student sees a waiting screen (`/pending`) with a timeline — Sent → Sports office checks (usually within a few days) → You can book — and "We'll email you". They can view live court availability while booking remains disabled until verification.
5. A staff member who approves IDs checks the photos (Flow 5). On approval the system sets `verified_until` to approval date + 6 months (the approver can override it). Status becomes `APPROVED` and an approval email is queued.
6. Nothing more is asked: the student accepted the rules before sending the photos, so booking is open straight away (the app's waiting page moves on to `/book`). The rules screen comes back only when a Super admin publishes a new version (a waiting student agrees on `/terms` and keeps their place in the queue; an approved one before their next booking), and before the photos of the next application (Flows 1 step 7 and 3).
7. If the ID is rejected, the student sees a screen (`/rejected`) quoting the staff reason with tips to fix it and one button back to the photo step, which asks for the rules again first (every upload starts with the rules). Re-uploading returns them to `PENDING`, and the approver sees the earlier reason ("Last time: …") next to the new photos (G16). When the approver did not allow new photos (decided 14 Dec 2026, H16; the default when stopping an approved student's access), the screen asks the student to visit the sports office instead and offers no upload.

## Flow 2: Booking a Court (Same Day)
1. Approved student opens `/book` (during configured operating hours, default `08:00–21:00` IST) and sees how many bookings they have left today, in words ("You can book 1 more today"). The grid auto-refreshes every 10–15 seconds.
2. Student picks a sport chip. Each court shows its times with a word and an icon: Free, Booked, You booked, Closed (with the block reason), Limit reached, or Over. A **Colour key** card explains them.
3. Student taps a free time. A confirm sheet (mobile) or dialog (desktop), "Book this court?", repeats the court and time, with pre-computed times (e.g. "Cancel free until 1:30 PM") and how much of today's quota it uses. The student taps **Book the court**.
4. FastAPI locks the student's `users` row, the sport's `sports` row and the court's `venues` row in that order (`FOR NO KEY UPDATE`, `FOR SHARE`, `FOR UPDATE`; only bookings for the same court wait for each other), validates all rules under those locks (verification and `booking_date <= verified_until`, accepted terms, the sport and court still being active, no other booking for this student in the slot, quota, and that nobody has booked the court), and confirms the booking in under 300ms.
5. The student sees **"You're in!"** with an **Invite friends** button and a 3-minute **Undo** toast (the self-cancel grace window).

**If someone just booked it:** If another student books the court between viewing and confirming, the API returns `409 SLOT_FULL`. The UI shows "Sorry, someone just booked that court.", refreshes the grid straight away, and keeps the student on the same screen so they can pick another time — no restart.

**Inviting friends:**
1. On the success screen (or in My bookings), the student taps **Invite friends**. A sheet shows a picture card with the sport, court, day and time, and their first name.
2. They tap **Share** (only shown where the browser can share), **Save image** (only when the picture could be drawn), or **Copy message** ("Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.").
3. Friends come and play on the booker's court. They do not book anything themselves. There is no invite link any more; an old link still opens `/book` and highlights the time.

## Flow 3: Admin WSP / Team Training Block with Preemption
1. A Super admin or Admin opens **Block courts** and answers three questions: which courts; when (start and end time, first day, and optionally repeat on weekdays such as Mon/Wed/Fri until a date, up to ~6 months), e.g. `16:00–17:30` for WSP / Sonia ma'am's training; and the reason students will see. On mobile this is a 3-step wizard (courts → when → reason & check).
2. A clash check lists how many students and bookings the block affects before saving.
3. The person blocking confirms ("Block & cancel 5 bookings"). Every overlapping booking is cancelled, each student's quota is restored, and a cancellation email with the block reason is queued for every affected student.

## Flow 4: Verification Expiry & Renewal
1. A daily job (00:05 IST) queues one reminder email for each student whose `verified_until` is `expiry_reminder_days` away (default 30) or closer, so a day the job missed is caught up the next night; a student whose date changes gets one more reminder for the new date.
2. When `verified_until` passes, the job sets `verification_status = EXPIRED` and transitions each remaining `CONFIRMED` booking dated after it to `CANCELLED_BY_ADMIN` with reason `VERIFICATION_EXPIRED`; quotas are restored and no cancellation email is sent on the expiry day. The student can still view the grid but cannot book; they see a "Time to re-check your ID" screen (`/reverify`) with the date and what happened to their bookings.
3. Every student (faculty and staff included) renews every 6 months. The student **accepts the terms and conditions again** (`/terms`) as the first step of the renewal, re-uploads their ID photos (`/onboarding/photos`) → `PENDING` → a Super admin or Admin re-approves (new `verified_until`) → the student can book, with nothing more to accept.
4. Alternatively, staff extend `verified_until` directly from **ID checks** (e.g., repeated or gap year), returning the student to `APPROVED`. This is a renewal too: the student must have accepted the terms for it (the app asks them when they next open it); until then staff see "This student hasn't agreed to the current terms and conditions yet" and nothing changes.

## Flow 5: Staff ID Check (Approve or Reject)
1. A Super admin or Admin opens **ID checks** (`/admin/verifications`). If nobody is waiting, it says "No IDs waiting — you're all caught up".
2. On desktop the first waiting student opens with both ID card photos side by side (click to zoom) next to their name and email. There is no checklist and no programme or year to check.
3. **Approve:** The approver clicks **Approve ID**. The system sets `verified_until` 6 months ahead (the approver can change it), the student becomes `APPROVED`, an approval email is queued, and the next waiting student opens automatically. Keyboard shortcuts: **A** approve, **R** reject, **→** next.
4. **Reject:** The approver clicks **Reject…** and picks one of four reasons — blurry or dark photo; not an AU ID card; name doesn't match; or other, with a short message. A preview shows exactly what the student will read. The button names the outcome ("Reject and tell Aarav"). The student becomes `REVOKED` and a revocation email with the reason is queued (with a link to send new photos when the approver left "Let {name} send new photos" ticked, the default for a rejection; otherwise it asks the student to visit the sports office); the next student opens.
5. **On mobile:** one student at a time, with Front / Back tabs and large Approve and Reject buttons kept well apart (no swipe-to-approve).
6. **Approve several at once:** The approver taps **Select several** (or **Select all**) in the list with photo thumbnails, then:
   - **Approve N** — everyone approved gets access for 6 months from today (`verification_validity_months`, ADR-012), so nobody is held back for want of a date.
   - There is no **Reject N…**: rejecting is never done in bulk (decided 18 Dec 2026). Every rejection needs its own reason (a blurry photo for one student, an alumnus for another), so it is done one student at a time with **Reject…** (step 4).
   A student whose status or photos changed meanwhile is skipped and named for follow-up; the rest go ahead.
7. Every approval and rejection is audit-logged.

## Flow 6: Staff Runs Today's Games
*Until 14 Dec 2026 this flow was "Staff Marks a No-Show (with Undo)". No-shows were removed by [ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md).*
1. A Super admin or Admin opens **Today** (`/admin/today`). On desktop it is a courts × hours board with the current hour labelled "Now"; a booked cell shows the booker's short name ("Aisha V."). On mobile it lists the games for one hour at a time (Now / Next / Later).
2. They open a booked slot. A panel (desktop) or bottom sheet (mobile) shows **Booked by** with the student's name, initials and email.
3. To cancel the booking (e.g. the student asked the desk), they tap **Cancel this booking…**: a reason of 5 to 500 characters the student can see is required and is stored on the booking, the student is emailed that same reason, and their quota is restored. If the slot is already running, the freed court is re-offered only while `walk_in_cutoff_mins` remain.

## Flow 7: Adding a Staff Member
1. A Super admin or Admin opens **More → Staff & roles** (`/admin/staff`) and clicks **Add staff member**.
2. They enter the person's `@ahduni.edu.in` email.
3. A **Super admin** picks one of two role cards — Super admin or Admin — each showing "Best for …", "Can …", and "Can't …". The button repeats the choice ("Add as Admin"). If they choose Super admin, the app asks once more, naming what the person will be able to change (booking rules and the terms and conditions, staff and roles). An **Admin** can only add Admins ("They join as an Admin…").
4. The staff record is created straight away. The first time the person signs in with Google they get that role — no onboarding, no ID upload, no expiry. (If the person already has an account, the new role applies from their next request.)
5. Later, from the same page, a Super admin can change a staff member's role or remove them. An Admin can remove Admins but can't change roles ("Only a Super admin can change someone's role."). The app refuses to remove or demote the last Super admin, including the Super admin removing or demoting themselves.
6. Every add, role change, and removal is audit-logged with who, when, and the before/after role.

## Flow 8: Student Self-Cancellation
1. Student opens **My bookings** (`/my-bookings`) and taps **Cancel booking** on a `CONFIRMED` booking (the button is hidden when `enable_self_cancellation` is `false`). The sheet asks "Cancel your 2:00 PM booking?" and says whether the booking goes back to today's limit; the student taps **Yes, cancel it** (or **Keep my booking**). Straight after booking, the **Undo** toast on the "You're in!" screen does the same during the 3-minute grace window, without the sheet.
2. The API accepts the cancel when `now_ist < start_time` and `start_time - now_ist >= self_cancel_cutoff_mins` (default 30 minutes), or within the 3-minute `created_at` grace window while `now_ist < end_time` (covers a walk-in misclick made mid-slot).
3. On success the booking becomes `CANCELLED_BY_USER`, the student's daily quota is restored, the app says "Your 2:00 PM booking is cancelled.", and the freed court is re-offered only if `end_time - now_ist >= walk_in_cutoff_mins`. Attempts outside both windows, or on a booking staff have already cancelled (including at the same moment — only one change to a booking can win), return `400 CANCELLATION_WINDOW_CLOSED`.

## Flow 9: Super Admin Sets Up Sports and Courts
1. A Super admin opens **More → Sports & courts** (`/admin/sports`). An Admin does not see the item; at the address they see "You don't have access to this page" and the API answers `403` (decision of 18 Dec 2026, [ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)). With no sports yet the page says "No sports yet" with **Add a sport**.
2. To start a sport they tap **Add a sport**, type its name (1 to 50 plain-text characters) and set the number of courts (1 to 20, default 4) with the stepper ("Makes Court 1 to Court 4"). One request creates the sport and its whole courts; students can book it straight away. A name already used (in any case) is refused on the name field.
3. To change the number of courts they use the stepper on the sport's card and tap **Save**. A higher number reopens retired courts first, then adds new ones, with nothing cancelled. A lower number retires the highest-numbered courts: first a warning shows how many bookings it cancels and how many students get an email, with the first bookings listed; the button repeats the count ("Retire & cancel 5 bookings").
4. **Close sport** warns the same way ("Close sport & cancel 5 bookings"), cancels every court's future bookings and hides the sport from students; **Reopen sport** makes it bookable again but restores no cancelled booking. **Rename** changes the name students see; nothing is deleted anywhere. Raising the courts of a closed sport only prepares them. If bookings changed while the warning was open, it shows the new numbers and asks to confirm again.
5. Each affected student gets one email that says what closed ("The sports office has closed Badminton for bookings" for a whole sport, "…closed Court 3 and Court 4…" for retired courts), their quota is restored, and the change is in the Activity log with the court count before and after.

## Flow 10: Super Admin Publishes New Rules (Terms and Conditions)
1. Only a Super admin sees **More → Rules & regulations** (`/admin/rules`); an Admin does not and is refused at the address and by the API (decided 18 Dec 2026).
2. The page shows the current version (who published it and when, or "the first version"), a one-rule-per-line editor holding every rule (none is locked) and a preview of what students read.
3. After editing, **Publish new version** asks for confirmation: every student will see the agreement again at their next sign-in and cannot book until they agree. If someone else published since the page was opened, the app says so and offers **Reload the rules**, keeping the draft. Text identical to the current rules is not published ("The rules are unchanged, so nothing was published.").
4. The new version is stored (`terms_versions`) and every student has to accept it, whatever their status: an approved student on `/terms` before their next booking, a waiting student on `/terms` before approval (keeping photos and place in the queue), a rejected or expired student before they send new photos. The acceptance and the publication are audit-logged.
