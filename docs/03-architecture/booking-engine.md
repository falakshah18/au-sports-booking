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
  - `utilization_pct = (confirmed_booked_mins / (operating_mins - merged_clipped_admin_block_mins)) * 100`. For each venue/date, reconstruct the operating windows from the schedule snapshot effective at each time (the `system_settings` audit entry must store complete before/after operating hours and `effective_at`); `operating_mins` is the union of those windows and any still-valid confirmed booking intervals preserved after a settings change. Clip and merge admin blocks to that same interval set, and sum only confirmed booked minutes intersecting it. `NO_SHOW` bookings are excluded (only `CONFIRMED` bookings are summed, so a rebooked `NO_SHOW` slot never exceeds 100%). Return `0.0` when the denominator is `<= 0`.

## 2. Atomic Booking Transaction (`POST /api/v1/bookings`)
1. Derive `booking_date = start_time.astimezone(ZoneInfo("Asia/Kolkata")).date()` server-side; validate `start_time < end_time`.
2. Resolve the target venue's `sport_id`, then lock the student's `users` row, the parent `sports` row, and target `venues` row in this order (`users` -> `sports` -> `venues`). Re-read the venue-to-sport relationship under lock; if it changed, retry or reject. This consistent order serializes quota checks and booking against asset deactivation and venue creation.
3. After acquiring the locks, confirm `user.verification_status == 'APPROVED'`, onboarding is complete (`id_card_front_path` and `id_card_back_path` present for students), and for students `booking_date <= user.verified_until` (else `403 ACCOUNT_UNVERIFIED`). Then require both `sport.is_active` and `venue.is_active`; otherwise reject with `409 SLOT_UNAVAILABLE`.
4. Confirm `booking_date` is within `[today_ist, today_ist + settings.advance_booking_days]`, `[start_time, end_time)` exactly matches a deterministically generated available slot/sub-slot for `venue_id` and `booking_date` (blocking arbitrary multi-hour requests), and `end_time - now_ist >= settings.walk_in_cutoff_mins`.
5. Enforce daily quota using `settings.quota_scope`:
   - If `'per_sport'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, sport_id, booking_date) < effective_daily_quota`.
   - If `'per_court'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, venue_id, booking_date) < effective_daily_quota`.
   - If `settings.max_courts_per_day` is non-null: count of distinct `venue_id` with `status IN ('CONFIRMED', 'NO_SHOW')` on `booking_date` (excluding current `venue_id` if already booked) `< max_courts_per_day`.
6. Confirm zero overlapping `CONFIRMED` bookings or `admin_blocks` on `venue_id` (backed by the DB `EXCLUDE USING gist` constraint).
7. Commit `CONFIRMED` booking (`201 Created`).

## 3. Admin Manual Booking, Block Preemption & Asset Deactivation
- **Manual Booking (`POST /api/v1/admin/bookings/manual`, optional):** Resolve the venue's sport, then lock `users` -> `sports` -> `venues`; recheck that the student is approved and both assets are active under lock. Allow any future `booking_date >= today_ist` up to the student's `verified_until` (bypassing `advance_booking_days`), enforce student quota unless `bypass_quota=true`, verify zero overlapping `CONFIRMED` bookings or `admin_blocks`, and record in `audit_logs`.
- **Recurring Expansion:** A `recurrence` payload (`weekdays`, `from_date`, `to_date`) is expanded server-side into one `admin_blocks` row per matching IST date, all sharing a new `recurrence_group_id`; the span must be `<= max_block_series_days`.
- **Admin Block Create/Edit (`POST /api/v1/admin/blocks`, `PATCH /api/v1/admin/blocks/{id}?scope=single|series`):** Acquire `SELECT ... FROM venues WHERE id = ANY(:venue_ids) ORDER BY id FOR UPDATE` before mutating `admin_blocks` (preventing concurrent student bookings from slipping in), transition overlapping `CONFIRMED` bookings where `end_time > now_ist` to `CANCELLED_BY_ADMIN`, set each booking's `cancellation_reason` to the block's `reason`, restore quotas, log to `audit_logs`, and insert cancellation emails carrying that same reason into `email_outbox` **in the same transaction** (sent asynchronously by the worker — see [ADR-005](../05-decisions/ADR-005-email-outbox.md)).
- **Sport / Venue Deactivation (`PATCH /api/v1/admin/sports/{id}`, `PATCH /api/v1/admin/venues/{id}`):** For sport deactivation, lock the `sports` row first, then all its `venues` rows in ascending `id` order; for venue deactivation, lock its parent `sports` row, then the venue row. Set `is_active = false` while those locks are held, then transition affected `CONFIRMED` bookings with `end_time > now_ist` to `CANCELLED_BY_ADMIN`, store a human-readable cause identifying the sport or venue deactivation in `cancellation_reason`, restore quotas, write audit rows, and insert cancellation emails carrying the same reason in the same transaction. `POST /admin/venues` must lock the parent sport row and reject creation under an inactive sport. These locks serialize with booking transactions, which recheck both active flags after locking.

## 4. Admin Override (`POST /api/v1/admin/bookings/{id}/override`)
- **Concurrent booking-state transitions:** Student self-cancellation and admin `CANCEL`/`NO_SHOW` must lock the same booking row (`SELECT ... FOR UPDATE`) and recheck `status = 'CONFIRMED'` inside the transaction before changing it. Exactly one transition may succeed; the losing self-cancel returns `400 CANCELLATION_WINDOW_CLOSED`, and the losing admin override returns `400 INVALID_OVERRIDE`. Apply the status change, audit record, and any outbox insert atomically so quota restoration and email enqueueing occur at most once.
- `NO_SHOW` (**Optional Admin Action**): Valid when `booking.status == 'CONFIRMED'`, `booking_date == today_ist`, and `start_time <= now_ist` (can be marked during the slot to release the court immediately, or later the same day for record accuracy); does not restore the student's daily quota; records in `audit_logs`.
- `CANCEL`: Valid only when `booking.status == 'CONFIRMED'` and `end_time > now_ist` with a non-empty `reason`; sets `CANCELLED_BY_ADMIN`, persists the request's `reason` in `cancellation_reason`, restores quota, records in `audit_logs`, and inserts an `email_outbox` row carrying the same reason in the same transaction.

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
- `PATCH /api/v1/admin/users/{id}/verification` must lock the `users` row (`SELECT ... FOR UPDATE`) to serialize against concurrent bookings. Whenever `verified_until` changes, clear `expiry_reminder_sent_at`. If `verified_until` is shortened (directly or via `program_id`/`admission_year` recomputation), immediately transition the student's `CONFIRMED` bookings dated after the new `verified_until` to `CANCELLED_BY_ADMIN` with `cancellation_reason = 'VERIFICATION_EXPIRED'`, restore quota, and queue cancellation emails carrying that reason; if shortened to `< today_ist`, also transition `verification_status` to `EXPIRED` immediately.

## 6. Scheduled Jobs (worker container, IST)
Run by the single `worker` process ([system-architecture.md](./system-architecture.md)); each job is idempotent and takes a PostgreSQL advisory lock so it never runs twice concurrently.
- **Expiry reminder (daily ≈00:05):** For `APPROVED` students with `verified_until = today_ist + expiry_reminder_days` and `expiry_reminder_sent_at` unset for this `verified_until`, insert a reminder into `email_outbox` and stamp `expiry_reminder_sent_at`.
- **Expiry sweep (daily ≈00:05):** Set `verification_status = 'EXPIRED'` for students with `verified_until < today_ist`; transition each `CONFIRMED` booking dated after `verified_until` to `CANCELLED_BY_ADMIN` with `cancellation_reason = 'VERIFICATION_EXPIRED'`, which restores quota. Do not enqueue a cancellation email on the expiry day.
- **Email sender (every few seconds):** Claim `PENDING` `email_outbox` rows with `SELECT ... FOR UPDATE SKIP LOCKED`, send via SMTP, mark `SENT`, or back off exponentially and mark `FAILED` after `EMAIL_MAX_ATTEMPTS`. Sending is throttled by `EMAIL_MAX_PER_MINUTE` / `EMAIL_DAILY_LIMIT` to stay under the Google Workspace limit (~2,000 messages/day per mailbox).
