# Core Business Rules Specification

> **Dynamic Configuration:** Every numeric threshold, time window, and toggle below is stored in `system_settings` (and optional per-sport overrides on `sports`) and can be updated live by admins on `/admin/settings` without code changes or server restarts. The values listed are the **seeded V1 defaults**.

## Rule 1: Operating Hours & Booking Window
- **Timezone:** `Asia/Kolkata` (IST).
- **Operating Hours:** `opening_time` to `closing_time` (default `08:00`–`20:00`), configurable to **any `HH:MM` time** (e.g., `08:10–20:00` or `08:30–20:00` shifts every slot accordingly). Existing `CONFIRMED` bookings remain valid for their booked `[start_time, end_time)` interval if hours or slot durations are edited mid-day.
- **Advance Window:** `advance_booking_days` (default `0` = same-day only) for student bookings; requests outside `[today_ist, today_ist + advance_booking_days]` or outside operating hours are rejected (`400 INVALID_WINDOW`). Admins can **optionally** create manual bookings on behalf of an approved student for **any future date** when needed.

## Rule 2: Daily Sport Quota
- Quota scope is controlled by `system_settings.quota_scope` (`'per_sport'` | `'per_court'`, default `'per_sport'`): a student may hold **at most `daily_quota` bookings** (default `1`, configurable globally via `default_daily_quota` or per sport via `sports.daily_quota_override`) of `CONFIRMED` or `NO_SHOW` status per sport (or per court) per calendar day, plus an optional `max_courts_per_day` cap (`NULL` = unlimited across different sports).
- Each standard slot spans `slot_duration_mins` (default `60`, configurable globally or per sport). Booking a partial sub-slot left by an admin block still counts as 1 booking toward that sport's daily quota.
- **Quota Refund Conditions:** Restored if cancelled by an admin (block preemption or manual override) or self-cancelled within the allowed window. Markings of `NO_SHOW` do **not** restore quota.
- **Admin Manual Bookings:** Count toward the student's daily quota and enforce quota limits by default, with an optional `bypass_quota` override for special cases.

## Rule 3: Mid-Slot Walk-In Cutoff
- If a slot's `start_time` has already passed, it remains bookable **if and only if** `end_time - current_ist_time >= walk_in_cutoff_mins` (default `15` minutes).

## Rule 4: Admin Slot Blocking & Automatic Preemption
- Admins can create or edit blocks on any `venue_id` for any date range and time interval (`start_time`, `end_time`) in `block_granularity_mins` increments (default `15` minutes, supporting 15- and 30-min WSP blocks such as `08:00–09:30`, `16:00–17:30`).
- **Conflict Resolution:** Saving a block automatically transitions overlapping `CONFIRMED` bookings whose `end_time > current_ist_time` to `CANCELLED_BY_ADMIN`, frees those students' daily sport quotas, and sends an automated email notification. Past/completed slots from earlier today are not retroactively cancelled.

## Rule 5: First-Time Eligibility & Admin Roles
- New student accounts start with `verification_status = PENDING` (`full_name` comes from Google OAuth) and must upload **Front & Back AU ID card photos** during `/onboarding` before booking (no typed phone or enrollment number).
- Admin approval sets `verification_status = APPROVED`. Verification happens **once, at first-time registration** — approval never expires.
- Admins may revoke access (or reject a blurry/invalid ID card) at any time by setting `verification_status = REVOKED`. Students can re-upload clearer Front & Back ID card photos on `/onboarding` (overwriting/deleting the previous files on disk and returning `verification_status` to `PENDING` for re-review). Admins can also promote/demote other `@ahduni.edu.in` users between `student` and `admin` directly from the Admin UI (`ADMIN_EMAILS` only bootstraps the initial admin).

## Rule 6: Self-Cancellation Window
- **Optional Feature:** Controlled live via `system_settings.enable_self_cancellation` (default `true`; admins can disable it anytime). When enabled, students can cancel their own `CONFIRMED` booking if `start_time - current_ist_time >= self_cancel_cutoff_mins` (default `30` minutes; `0` allows anytime before start) **or** within a **3-minute grace period after `created_at`** (`current_ist_time - created_at <= 3 mins` and `current_ist_time < start_time`) for accidental misclicks. When disabled, `POST /bookings/{id}/cancel` returns `403 FEATURE_DISABLED` and the UI hides the Cancel button.
