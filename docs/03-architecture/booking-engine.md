# Booking Engine & Interval Math

## 1. Deterministic On-the-Fly Slot Generation & Capacity Math
Empty slots are **never pre-stored in PostgreSQL**—they are computed deterministically from `system_settings` (with `sports.slot_duration_override` / `sports.daily_quota_override` applied if set) so any admin settings change takes effect immediately.
- **Dynamic Start-Time Shifting:** `opening_time` and `closing_time` can be set to any valid `HH:MM` time (e.g., `08:10–20:00` or `08:30–20:00` shifts slots from `opening_time` forward).
- **Capacity Formula:**
  - `full_slots_per_court = floor((closing_time - opening_time) / slot_duration_mins)` (e.g., `720 / 60 = 12` slots/court/day).
  - `leftover_mins = (closing_time - opening_time) mod slot_duration_mins`; if `leftover_mins >= walk_in_cutoff_mins`, one **shorter final slot** `[closing_time - leftover_mins, closing_time)` is added (e.g., `08:10–20:00` → 11 full slots + `19:10–20:00`). Shorter leftovers are dropped.
  - `total_sport_slots = slots_per_court * active_venues_count` (e.g., `12 * 3 = 36` for 3 Badminton courts).
- **Per-Window Resolution (`GET /slots`):**
  1. Partition `[opening_time, closing_time)` into `slot_duration_mins` windows `[W_start, W_end)`, plus the shorter final window when applicable.
  2. Subtract any overlapping `admin_blocks` (aligned to `block_granularity_mins`, default `15`). This yields `0`, `1`, or `2` remaining sub-intervals (e.g., a mid-slot block splits one window into two). Discard/mark `BLOCKED` any sub-interval shorter than `walk_in_cutoff_mins`.
  3. Check overlapping `CONFIRMED` bookings (`MY_BOOKING` or `BOOKED`; if operating hours or `slot_duration_mins` were changed mid-day, render existing bookings by their actual `[start_time, end_time)` without locking unbooked adjacent minutes), then `sub_end - now_ist < walk_in_cutoff_mins` (`PAST`), then user quota (`QUOTA_LOCKED`), else `AVAILABLE`.
- **Analytics Utilization % Formula:** Computed by minutes rather than static slot counts so mid-month duration changes or partial blocks stay exact:
  - `utilization_pct = (confirmed_booked_mins / (operating_mins - merged_clipped_admin_block_mins)) * 100` (summing `CONFIRMED` booked minutes only, merging overlapping `admin_blocks` per venue, clipping blocks to `[opening_time, closing_time)`, so rebooked `NO_SHOW` slots never exceed 100%, and returning `0.0` if the denominator is `<= 0`)

## 2. Atomic Booking Transaction (`POST /api/v1/bookings`)
1. Derive `booking_date = start_time.astimezone(ZoneInfo("Asia/Kolkata")).date()` server-side; validate `start_time < end_time`.
2. Lock the student's `users` row (`SELECT ... FROM users WHERE id = :user_id FOR UPDATE`) and then the target `venues` row (`SELECT ... FROM venues WHERE id = :venue_id FOR UPDATE`) in consistent lock order (`users` -> `venues`) to prevent both cross-court quota races and booking-vs-block races.
3. Confirm `user.verification_status == 'APPROVED'`, onboarding is complete (`id_card_front_path` and `id_card_back_path` present for students), and for students `booking_date <= user.verified_until` (else `403 ACCOUNT_UNVERIFIED`).
4. Confirm `booking_date` is within `[today_ist, today_ist + settings.advance_booking_days]`, `[start_time, end_time)` exactly matches a deterministically generated available slot/sub-slot for `venue_id` and `booking_date` (blocking arbitrary multi-hour requests), and `end_time - now_ist >= settings.walk_in_cutoff_mins`.
5. Enforce daily quota using `settings.quota_scope`:
   - If `'per_sport'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, sport_id, booking_date) < effective_daily_quota`.
   - If `'per_court'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, venue_id, booking_date) < effective_daily_quota`.
   - If `settings.max_courts_per_day` is non-null: count of distinct `venue_id` with `status IN ('CONFIRMED', 'NO_SHOW')` on `booking_date` (excluding current `venue_id` if already booked) `< max_courts_per_day`.
6. Confirm zero overlapping `CONFIRMED` bookings or `admin_blocks` on `venue_id` (backed by the DB `EXCLUDE USING gist` constraint).
7. Commit `CONFIRMED` booking (`201 Created`).

## 3. Admin Manual Booking, Block Preemption & Asset Deactivation
- **Manual Booking (`POST /api/v1/admin/bookings/manual`, optional):** Lock `users` row then target `venues` row, allow any future `booking_date >= today_ist` up to the student's `verified_until` (bypassing `advance_booking_days`), enforce student quota on manual bookings unless `bypass_quota=true`, verify zero overlapping `CONFIRMED` bookings or `admin_blocks`, and record in `audit_logs`.
- **Recurring Expansion:** A `recurrence` payload (`weekdays`, `from_date`, `to_date`) is expanded server-side into one `admin_blocks` row per matching IST date, all sharing a new `recurrence_group_id`; the span must be `<= max_block_series_days`.
- **Admin Block Create/Edit (`POST /api/v1/admin/blocks`, `PATCH /api/v1/admin/blocks/{id}?scope=single|series`):** Acquire `SELECT ... FROM venues WHERE id = ANY(:venue_ids) ORDER BY id FOR UPDATE` before mutating `admin_blocks` (preventing concurrent student bookings from slipping in), transition overlapping `CONFIRMED` bookings where `end_time > now_ist` to `CANCELLED_BY_ADMIN` (auto-restoring quotas), log to `audit_logs`, and insert cancellation emails into `email_outbox` **in the same transaction** (sent asynchronously by the worker — see [ADR-005](../05-decisions/ADR-005-email-outbox.md)).
- **Sport / Venue Deactivation (`PATCH /api/v1/admin/sports/{id}`, `PATCH /api/v1/admin/venues/{id}`):** When setting `is_active = false`, acquire `SELECT ... FROM venues WHERE ... ORDER BY id FOR UPDATE`, transition all future `CONFIRMED` bookings (`end_time > now_ist`) on the affected venue(s) to `CANCELLED_BY_ADMIN` (auto-restoring daily quotas), log to `audit_logs`, and insert cancellation emails into `email_outbox` **in the same transaction**.

## 4. Admin Override (`POST /api/v1/admin/bookings/{id}/override`)
- `NO_SHOW` (**Optional Admin Action**): Valid when `booking.status == 'CONFIRMED'`, `booking_date == today_ist`, and `start_time <= now_ist` (can be marked during the slot to release the court immediately, or later the same day for record accuracy); does not restore the student's daily quota; records in `audit_logs`.
- `CANCEL`: Valid only when `booking.status == 'CONFIRMED'` and `end_time > now_ist`; sets `CANCELLED_BY_ADMIN`, restores quota, records in `audit_logs`, and inserts an `email_outbox` row in the same transaction.

## 5. Verification Expiry (`verified_until`)
Computed on approval (single or bulk) and re-computed when an admin corrects program/admission year, using the **earliest** applicable limit. No duration is hardcoded; every input is admin-configurable and may be unset ([ADR-003](../05-decisions/ADR-003-verification-expiry.md)).
```
candidates = []
if settings.verification_validity_months is not null:
    candidates.append(approval_date_ist + verification_validity_months)
if settings.academic_year_end is set and user.program_id and user.admission_year:
    candidates.append(date(user.admission_year + program.duration_years,
                           academic_year_end_month, academic_year_end_day))
verified_until = admin_override or min(candidates)
if verified_until is None: approval refused -> returned in needs_verified_until[]
```
- Admins have no `verified_until` and never expire.
- Shortening `verified_until` immediately cancels the student's `CONFIRMED` bookings dated after it (`CANCELLED_BY_ADMIN`, reason `VERIFICATION_EXPIRED`, email queued).

## 6. Scheduled Jobs (worker container, IST)
Run by the single `worker` process ([system-architecture.md](./system-architecture.md)); each job is idempotent and takes a PostgreSQL advisory lock so it never runs twice concurrently.
- **Expiry reminder (daily ≈00:05):** For `APPROVED` students with `verified_until = today_ist + expiry_reminder_days` and `expiry_reminder_sent_at` unset for this `verified_until`, insert a reminder into `email_outbox` and stamp `expiry_reminder_sent_at`.
- **Expiry sweep (daily ≈00:05):** Set `verification_status = 'EXPIRED'` for students with `verified_until < today_ist`; cancel any `CONFIRMED` bookings dated after `verified_until`. No email on the expiry day.
- **Email sender (every few seconds):** Claim `PENDING` `email_outbox` rows with `SELECT ... FOR UPDATE SKIP LOCKED`, send via SMTP, mark `SENT`, or back off exponentially and mark `FAILED` after `EMAIL_MAX_ATTEMPTS`. Sending is throttled by `EMAIL_MAX_PER_MINUTE` / `EMAIL_DAILY_LIMIT` to stay under the Google Workspace limit (~2,000 messages/day per mailbox).
