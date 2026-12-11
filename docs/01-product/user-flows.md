# User Flows

## Flow 1: First-Time Student Registration & Approval
1. Student signs in with their `@ahduni.edu.in` Google account.
2. FastAPI creates a `User` record (`status = PENDING`, `full_name` from Google OAuth; unless the email is in `ADMIN_EMAILS`, which auto-assigns `role = 'admin'` and `APPROVED` and skips onboarding) and routes the student to `/onboarding`.
3. On `/onboarding` the student selects their **program** and **admission year**, uploads **Front & Back photos of their AU ID card** (no phone or enrollment number input), and ticks the storage consent. The server converts the photos to compressed WebP.
4. Student views live slot availability while booking remains disabled until verification.
5. Admin/reception opens **Admin -> Student Verification**, inspects the ID card photos against the selected program & year (correcting them if needed), selects students via checkboxes, and clicks **Bulk Approve**.
6. The system computes each student's `verified_until` from the configured expiry limits (or the admin enters it if none apply). Status becomes `APPROVED`, booking unlocks immediately, and an approval email is queued.

## Flow 2: Same-Day Student Booking
1. Approved student opens `/book` (during configured operating hours, default `08:00–20:00` IST) and sees the top **Daily Quota Banner**. The grid auto-refreshes every 10–15 seconds.
2. Student picks a sport, taps a green slot, and confirms in the modal.
3. FastAPI acquires a PostgreSQL row lock (`SELECT FOR UPDATE`), validates all rules (including `booking_date <= verified_until`), and confirms the booking in under 300ms.

## Flow 3: Admin WSP / Team Training Block with Preemption
1. Admin opens **Admin -> Slot Blocking**, selects courts, ticks weekdays (e.g., Mon/Wed/Fri) and a date range (or single dates), and sets `16:00–17:30` for WSP / Sonia ma'am's training.
2. System previews any overlapping student bookings.
3. Admin confirms; overlapping bookings are auto-cancelled, student quotas are restored, and cancellation emails are queued.

## Flow 4: Verification Expiry & Renewal
1. A daily job (≈00:05 IST) queues a reminder email for students whose `verified_until` is `expiry_reminder_days` away (default 30).
2. When `verified_until` passes, the job sets `verification_status = EXPIRED` and transitions each remaining `CONFIRMED` booking dated after it to `CANCELLED_BY_ADMIN` with reason `VERIFICATION_EXPIRED`; quotas are restored and no cancellation email is sent on the expiry day. The student can still view the grid but cannot book.
3. The student re-uploads their ID card (and updates program/year if needed) on `/onboarding` → `PENDING` → admin re-approves (new `verified_until`).
4. Alternatively, an admin extends `verified_until` directly from **Admin -> Student Verification** (e.g., repeated or gap year), returning the student to `APPROVED`.

## Flow 5: Student Self-Cancellation
1. Student opens `/my-bookings` and taps **Cancel** on a `CONFIRMED` booking (the button is hidden when `enable_self_cancellation` is `false`).
2. The API accepts the cancel when `now_ist < start_time` and `start_time - now_ist >= self_cancel_cutoff_mins` (default 30 minutes), or within the 3-minute `created_at` grace window while `now_ist < end_time` (covers a walk-in misclick made mid-slot).
3. On success the booking becomes `CANCELLED_BY_USER`, the student's daily quota is restored, and the freed time is re-offered only if `end_time - now_ist >= walk_in_cutoff_mins`. Attempts outside both windows return `400 CANCELLATION_WINDOW_CLOSED`.
