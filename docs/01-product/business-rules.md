# Core Business Rules Specification

> **Dynamic Configuration:** Every numeric threshold, time window, and toggle below is stored in `system_settings` (and optional per-sport overrides on `sports`) and can be updated live by admins on `/admin/settings` without code changes or server restarts. The values listed are the **seeded V1 defaults**. Settings marked **"no default"** are deliberately left unset (`NULL`) until the sports department decides them — see [Open Items](../06-open-items.md).

## Rule 1: Operating Hours & Booking Window
- **Timezone:** `Asia/Kolkata` (IST).
- **Operating Hours:** `opening_time` to `closing_time` (default `08:00`–`20:00`), configurable to **any `HH:MM` time** (e.g., `08:10–20:00` or `08:30–20:00` shifts every slot accordingly). Existing `CONFIRMED` bookings remain valid for their booked `[start_time, end_time)` interval if hours or slot durations are edited mid-day.
- **Short Final Slot:** If operating hours do not divide evenly by `slot_duration_mins`, the leftover time at the end of the day is offered as a **shorter final slot** (e.g., `08:10–20:00` with 60-min slots → last slot `19:10–20:00`, 50 mins), provided it is at least `walk_in_cutoff_mins` long. It counts as 1 booking toward the daily quota, like any partial sub-slot.
- **Advance Window:** `advance_booking_days` (default `0` = same-day only) for student bookings; requests outside `[today_ist, today_ist + advance_booking_days]` or outside operating hours are rejected (`400 INVALID_WINDOW`). Admins can **optionally** create manual bookings on behalf of an approved student for **any future date** when needed.
- **Capacity:** In V1 one booking reserves the **whole court** for the booking student. Per-player capacity is an open item (schema to be shared later).

## Rule 2: Daily Sport Quota
- Quota scope is controlled by `system_settings.quota_scope` (`'per_sport'` | `'per_court'`, default `'per_sport'`): a student may hold **at most `daily_quota` bookings** (default `1`, configurable globally via `default_daily_quota` or per sport via `sports.daily_quota_override`) of `CONFIRMED` or `NO_SHOW` status per sport (or per court) per calendar day, plus an optional `max_courts_per_day` cap (`NULL` = unlimited across different sports).
- Each standard slot spans `slot_duration_mins` (default `60`, configurable globally or per sport). Booking a partial sub-slot (left by an admin block or the short final slot) still counts as 1 booking toward that sport's daily quota.
- **Quota Refund Conditions:** Restored if cancelled by an admin (block preemption, manual override, or sport/venue deactivation) or self-cancelled within the allowed window. Markings of `NO_SHOW` do **not** restore quota.
- **Admin Manual Bookings:** Count toward the student's daily quota and enforce quota limits by default, with an optional `bypass_quota` override for special cases.

## Rule 3: Mid-Slot Walk-In Cutoff
- If a slot's `start_time` has already passed, it remains bookable **if and only if** `end_time - current_ist_time >= walk_in_cutoff_mins` (default `15` minutes).

## Rule 4: Admin Slot Blocking & Automatic Preemption
- Admins can create or edit blocks on any `venue_id` for any date range and time interval (`start_time`, `end_time`) in `block_granularity_mins` increments (default `15` minutes, supporting 15- and 30-min WSP blocks such as `08:00–09:30`, `16:00–17:30`). A block may not overlap another block on the same venue — the save is rejected with `409 SLOT_UNAVAILABLE` and the DB exclusion constraint prevents it.
- **Recurring Blocks:** Admins tick weekdays (e.g., Mon/Wed/Fri) and pick a start and end date; the system creates one block per matching date, sharing a `recurrence_group_id` so the whole series can be edited or deleted together. A series may span at most `max_block_series_days` (default `183`, ~6 months) to stop typos from blocking courts for years.
- **Conflict Resolution:** Saving a block automatically transitions overlapping `CONFIRMED` bookings whose `end_time > current_ist_time` to `CANCELLED_BY_ADMIN`, frees those students' daily sport quotas, and emails the affected students (Rule 7). Past/completed slots from earlier today are not retroactively cancelled.

## Rule 5: Student Verification, Expiry & Admin Roles
- New student accounts start with `verification_status = PENDING` (`full_name` comes from Google OAuth). During `/onboarding` the student selects their **program** and **admission year** and uploads **Front & Back AU ID card photos** before booking (no typed phone or enrollment number).
- Admins check the program and admission year against the ID card (correcting them if needed) and approve, setting `verification_status = APPROVED` and a **`verified_until` date**.
- **Verification expires** — it must never outlive the student's time at AU (see [ADR-003](../05-decisions/ADR-003-verification-expiry.md)). `verified_until` is the **earliest** of the configured limits that apply:
  - **Periodic re-verification:** `approval date + verification_validity_months` (**no default**; 6 months has been proposed).
  - **Course end:** `academic_year_end` (day & month, **no default**) of year `admission_year + program.duration_years`. Programs and their durations are admin-managed — none are hardcoded.
  - If no limit is configured or computable, the admin **must enter `verified_until` manually** when approving. Admins can always set or extend `verified_until` by hand (e.g., repeated or gap year).
- Students cannot book any date after `verified_until`. A daily job emails a reminder `expiry_reminder_days` before expiry (default `30`) and, once the date passes, sets `verification_status = EXPIRED` and cancels any remaining bookings dated after `verified_until`.
- **Renewal:** An `EXPIRED` student either re-uploads their ID card (and updates program/year) on `/onboarding`, returning to `PENDING` for re-review, or an admin extends `verified_until`, returning them straight to `APPROVED`.
- Admins may revoke access (or reject a blurry/invalid ID card) at any time by setting `verification_status = REVOKED`. Students can re-upload clearer Front & Back ID card photos on `/onboarding` (replacing the previous files and returning `verification_status` to `PENDING`). Revoking also cancels the student's future `CONFIRMED` bookings (`CANCELLED_BY_ADMIN`, quota restored, email queued). Admins can also promote/demote other `@ahduni.edu.in` users between `student` and `admin` directly from the Admin UI (`ADMIN_EMAILS` only bootstraps the initial admin).
- **ID Card Photo Retention:** Photos are kept **permanently** so staff can always re-check a student, stored as compressed WebP (see [ADR-006](../05-decisions/ADR-006-id-card-storage.md)). Students give consent on `/onboarding`; an admin can delete a student's photos on request — this resets them to `PENDING`, clears `verified_until` and `id_card_consent_at`, and cancels any future `CONFIRMED` bookings as `CANCELLED_BY_ADMIN` with an email, so access never outlives the evidence for it.

## Rule 6: Self-Cancellation Window
- **Optional Feature:** Controlled live via `system_settings.enable_self_cancellation` (default `true`; admins can disable it anytime). When enabled, students can cancel their own `CONFIRMED` booking if `start_time - current_ist_time >= self_cancel_cutoff_mins` (default `30` minutes; `0` allows anytime before start) **or** within a **3-minute grace period after `created_at`** (`current_ist_time - created_at <= 3 mins` and `current_ist_time < end_time`, covering walk-in misclicks too). A mid-slot grace-window cancellation releases the slot (bookable again if `end_time - current_ist_time >= walk_in_cutoff_mins`) and restores the student's daily quota, **unless** an admin has already marked the booking `NO_SHOW` (which is non-`CONFIRMED` and returns `400 CANCELLATION_WINDOW_CLOSED`). When disabled, `POST /bookings/{id}/cancel` returns `403 FEATURE_DISABLED` and the UI hides the Cancel button.

## Rule 7: Email Notifications
Emails are sent from the official AU Google Workspace mailbox through a database-backed outbox with retries ([ADR-005](../05-decisions/ADR-005-email-outbox.md)). Students are emailed **only** when:
1. Their verification is **approved**.
2. Their access is **revoked** (including ID card rejection), with the reason and a link to re-upload.
3. Their verification **expires in `expiry_reminder_days`** days.
4. An admin **cancels their booking** — manual override, block preemption, or sport/venue deactivation — with court, time, and reason.

No emails are sent for booking confirmations, self-cancellations, or on the expiry day itself.
