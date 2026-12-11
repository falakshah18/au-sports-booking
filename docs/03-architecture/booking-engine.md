# Booking Engine & Interval Math

## 1. Deterministic On-the-Fly Slot Generation & Capacity Math
Empty slots are **never pre-stored in PostgreSQL**—they are computed deterministically from `system_settings` (with `sports.slot_duration_override` / `sports.daily_quota_override` applied if set) so any admin settings change takes effect immediately.
- **Dynamic Start-Time Shifting:** `opening_time` and `closing_time` can be set to any valid `HH:MM` time (e.g., `08:10–20:00` or `08:30–20:00` shifts slots from `opening_time` forward).
- **Court Capacity:** Every court (`venues` row) has a `capacity` = players per slot. `capacity = 1` is a **whole court**: one booking takes it. `capacity > 1` is **shared spots**: up to `capacity` students can each book one spot in the same slot. Each spot is its own `bookings` row and counts 1 toward the student's daily quota and `max_courts_per_day`, exactly like a whole-court booking. A student can hold only **one spot per slot**. There is no group booking and no waitlist; friends each book their own spot (via the Invite friends link).
- **Capacity Formula:**
  - `full_slots_per_court = floor((closing_time - opening_time) / slot_duration_mins)` (e.g., `720 / 60 = 12` slots/court/day).
  - `leftover_mins = (closing_time - opening_time) mod slot_duration_mins`; if `leftover_mins >= walk_in_cutoff_mins`, one **shorter final slot** `[closing_time - leftover_mins, closing_time)` is added (e.g., `08:10–20:00` → 11 full slots + `19:10–20:00`). Shorter leftovers are dropped.
  - `total_sport_slots = slots_per_court * active_venues_count` (e.g., `12 * 3 = 36` for 3 Badminton courts).
  - `total_sport_spots = sum over active courts of (slots_per_court * capacity)` (e.g., `12 * 4 * 3 = 144` player spots a day for 3 Badminton courts of capacity 4).
  - `booked_count` = `CONFIRMED` bookings on the court that overlap the slot. Normally they share the slot's `start_time`; overlap also catches bookings kept from before a mid-day change of operating hours or `slot_duration_mins`, so a kept booking takes one spot in every new slot it overlaps. `NO_SHOW` and cancelled bookings do not count. `spots_left = max(capacity - booked_count, 0)`.
- **Per-Window Resolution (`GET /slots`):**
  1. Partition `[opening_time, closing_time)` into `slot_duration_mins` windows `[W_start, W_end)`, plus the shorter final window when applicable.
  2. Subtract any overlapping `admin_blocks` (aligned to `block_granularity_mins`, default `15`). This yields `0`, `1`, or `2` remaining sub-intervals (e.g., a mid-slot block splits one window into two). Discard or mark as `blocked` (with the block's `reason` as `block_reason`) any sub-interval shorter than `walk_in_cutoff_mins`.
  3. For each remaining slot or sub-slot, compute `booked_count` and `spots_left`, then give it the **first** state that applies:

     | State | When | Student UI (always text + icon) |
     | :--- | :--- | :--- |
     | `blocked` | Covered by an admin block | Closed, with the block reason |
     | `mine` | The student has a `CONFIRMED` booking here (`is_mine = true`, `my_booking_id` set) | You're in |
     | `past` | `sub_end - now_ist < walk_in_cutoff_mins` | Over |
     | `full` | `spots_left = 0` | Full (whole court: Booked) |
     | `limit` | The student cannot book it because of the daily quota, the per-court quota, or `max_courts_per_day` (same rules as §2 step 7) | Limit reached |
     | `last` | `capacity > 1` and `spots_left = 1` | Last spot — "1 left" |
     | `open` | Otherwise | "N left" with a dot meter (whole court: Available) |

     "Selected" is a client-only state while the confirm sheet is open. `last` is shown only when it is literally true (no fake urgency). The response carries counts only, never who booked.
- **Capacity Changes & Closing a Court:** A new `capacity` applies to new bookings only. Lowering it never cancels existing bookings: if `booked_count >= capacity` the slot simply shows `full` (`spots_left` is never negative). Raising it opens the extra spots at once. Setting `is_active = false` on a court (or on its sport) removes the court from `GET /slots` and new bookings **and cancels its future `CONFIRMED` bookings**, restoring quotas and emailing each affected student (§3).
- **Analytics Utilization % Formula:** Computed by player-minutes rather than static slot counts, so mid-month duration changes, partial blocks, and shared courts stay exact:
  - `utilization_pct = (confirmed_booked_mins / sum over courts of (capacity * (operating_mins - merged_clipped_admin_block_mins))) * 100` (uses each court's current `capacity`)
  - **Operating minutes come from schedule snapshots:** for each court/date, reconstruct the operating windows from the schedule snapshot effective at each time (the `system_settings` audit entry must store complete before/after operating hours and `effective_at` — [database.md](./database.md)); `operating_mins` is the union of those windows and any still-valid confirmed booking intervals preserved after a settings change.
  - The numerator sums `CONFIRMED` booked minutes intersecting that interval set only. A no-show frees the spot and someone else may book it, so also counting `NO_SHOW` minutes could push utilization past 100%; no-shows are excluded and reported as their own count.
  - Blocks are merged per court (a safeguard — the `admin_blocks` exclusion constraint already prevents overlapping blocks on one court) and clipped to that same interval set before their minutes are subtracted.
  - If the denominator is `<= 0` (for example, a court blocked all day), `utilization_pct` is `0.0`.

## 2. Atomic Booking Transaction (`POST /api/v1/bookings`)
1. Reject staff callers (`403 FORBIDDEN_ROLE`; staff do not book courts). Derive `booking_date = start_time.astimezone(ZoneInfo("Asia/Kolkata")).date()` server-side; validate `start_time < end_time`.
2. **Lock:** resolve the target court's `sport_id`, then lock the student's `users` row (`SELECT ... FROM users WHERE id = :user_id FOR UPDATE`), the parent `sports` row, and the target court (`SELECT ... FROM venues WHERE id = :venue_id FOR UPDATE`), always in this order (`users` -> `sports` -> `venues`). Re-read the venue-to-sport relationship under the lock; if it changed, retry or reject. The venue lock makes all bookings for this court run one at a time and also serialises bookings against block creation (§3). The user lock stops one student's parallel requests for different courts from both passing the quota check. This consistent order also serialises quota checks and bookings against sport/court deactivation and court creation (§3).
3. **Student** (checked after the locks are held): `user.verification_status == 'APPROVED'`, onboarding is complete (`id_card_front_path` and `id_card_back_path` present), and `booking_date <= user.verified_until` (else `403 ACCOUNT_UNVERIFIED`).
4. **Court:** both `sport.is_active` and `venue.is_active` (rechecked under the locks), and no `admin_blocks` row overlaps `[start_time, end_time)` (else `409 SLOT_UNAVAILABLE`).
5. **Time:** `booking_date` is within `[today_ist, today_ist + settings.advance_booking_days]`, `[start_time, end_time)` exactly matches a deterministically generated slot/sub-slot for `venue_id` and `booking_date` (blocking arbitrary multi-hour requests), and `end_time - now_ist >= settings.walk_in_cutoff_mins` (else `400 INVALID_WINDOW`).
6. **One spot per student:** the student has no `CONFIRMED` booking on this court overlapping `[start_time, end_time)` (else `409 ALREADY_BOOKED_THIS_SLOT`).
7. **Quota** using `settings.quota_scope` (each spot counts 1; else `409 QUOTA_EXCEEDED`):
   - If `'per_sport'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, sport_id, booking_date) < effective_daily_quota`.
   - If `'per_court'`: count of `CONFIRMED`/`NO_SHOW` bookings for `(user.id, venue_id, booking_date) < effective_daily_quota`.
   - If `settings.max_courts_per_day` is non-null: count of distinct `venue_id` with `status IN ('CONFIRMED', 'NO_SHOW')` on `booking_date` (excluding current `venue_id` if already booked) `< max_courts_per_day`.
8. **Capacity:** `taken` = `CONFIRMED` bookings on this court overlapping `[start_time, end_time)`. If `taken >= venue.capacity` → `409 SLOT_FULL` (the last spot went).
9. **Spot number:** `spot_no` = the lowest number in `1..venue.capacity` not used by those `taken` bookings.
10. Insert the `CONFIRMED` booking with its `spot_no` and commit (`201 Created`).
11. **Database backstop:** if the insert hits `uq_bookings_venue_start_user`, return `409 ALREADY_BOOKED_THIS_SLOT`; if it hits `uq_bookings_venue_start_spot`, return `409 SLOT_FULL` ([database.md](./database.md)). Under the venue lock these should never fire; they protect against any future code path that forgets the lock. They must never surface as a `500`.

**Cancelling a spot (`POST /api/v1/bookings/{id}/cancel`):** Each spot is its own booking, so the self-cancel rules (`now_ist < start_time` and `start_time - now_ist >= self_cancel_cutoff_mins` — a cutoff of `0` allows anytime strictly before start — or the 3-minute grace window after `created_at`, while `now_ist < end_time` so a walk-in booked mid-slot can still be undone) apply to each booking on its own. Only a `CONFIRMED` booking can be cancelled; one already marked `NO_SHOW` returns `400 CANCELLATION_WINDOW_CLOSED`. Cancelling sets `CANCELLED_BY_USER` (storing the optional student reason), restores the quota, and frees that spot at once: the partial unique indexes ignore non-`CONFIRMED` rows, so the `spot_no` can be reused. After the slot has started, the freed spot is offered again only while `end_time - now_ist >= walk_in_cutoff_mins` (step 5). Freeing a spot can never exceed capacity, so no venue lock is needed; the booking row itself is locked (`SELECT ... FOR UPDATE`) and `status = 'CONFIRMED'` is rechecked inside the transaction, so a student cancel and a staff action cannot both apply (§4).

## 3. Admin Manual Booking, Block Preemption & Sport/Court Deactivation
- **Manual Booking (`POST /api/v1/admin/bookings/manual`, optional; Super admin or Reception admin):** Runs the same transaction as §2 (resolve the court's sport, then lock `users` -> `sports` -> `venues`; recheck under lock that the student is approved and both the sport and court are active; one spot per student, capacity count, lowest free `spot_no`, unique-index backstop), with these differences: the target `user_id` must be a student; any future `booking_date >= today_ist` up to the student's `verified_until` is allowed (bypassing `advance_booking_days`); quota is enforced unless `bypass_quota=true`. Recorded in `audit_logs`.
- **Recurring Expansion:** A `recurrence` payload (`weekdays`, `from_date`, `to_date`) is expanded server-side into one `admin_blocks` row per matching IST date, all sharing a new `recurrence_group_id`; the span must be `<= max_block_series_days`.
- **Admin Block Create/Edit (`POST /api/v1/admin/blocks`, `PATCH /api/v1/admin/blocks/{id}?scope=single|series`; Super admin only):** In one transaction:
  1. Acquire `SELECT ... FROM venues WHERE id = ANY(:venue_ids) ORDER BY id FOR UPDATE` before mutating `admin_blocks`, so no student booking can slip in while the block is saved.
  2. Insert or update the block rows. A block that overlaps another `admin_blocks` row on the same court is rejected with `409 SLOT_UNAVAILABLE` (backed by the `admin_blocks` exclusion constraint — [database.md](./database.md)). A `scope=series` edit moves every row of the `recurrence_group_id` in one statement, so the series never overlaps itself part-way through the update.
  3. Cancel **every** `CONFIRMED` booking that overlaps the block and has `end_time > now_ist` (including in-progress bookings) — all spots, for every student in those slots — setting `CANCELLED_BY_ADMIN`, setting each booking's `cancellation_reason` to the block's `reason`, and restoring quotas.
  4. Log to `audit_logs`.
  5. Insert **one `BOOKING_CANCELLED_BY_ADMIN` email per affected student** into `email_outbox` **in the same transaction** (listing each of that student's cancelled bookings — court and time — and carrying that same reason). The worker sends them asynchronously ([ADR-005](../05-decisions/ADR-005-email-outbox.md)).

  **Previews write nothing.** `POST /api/v1/admin/blocks/preview` is read-only (`200 OK`, creates no rows): it runs the same overlap query and returns the affected bookings plus counts of bookings and students (so the UI can say "Block & cancel 5 bookings" before saving), `can_create`, and any overlaps with existing blocks. `PATCH /api/v1/admin/blocks/{id}` with `confirm=false` (the default) returns the same kind of read-only preview with `can_update` and `block_conflicts`; only `confirm=true` runs steps 1–5.
- **Sport / Court Deactivation (`PATCH /api/v1/admin/sports/{id}`, `PATCH /api/v1/admin/venues/{id}` with `is_active = false`; Super admin only):** In one transaction, the same way as a block:
  1. Lock before changing anything, so no student booking can slip in. For sport deactivation, lock the `sports` row first, then all its `venues` rows in ascending `id` order (`SELECT ... FROM venues WHERE sport_id = :sport_id ORDER BY id FOR UPDATE`); for court deactivation, lock its parent `sports` row, then the venue row (`SELECT ... FROM venues WHERE id = :venue_id FOR UPDATE`).
  2. Set `is_active = false` while those locks are held.
  3. Cancel **every** affected `CONFIRMED` booking (`end_time > now_ist`) on the court(s) — all spots — setting `CANCELLED_BY_ADMIN`, storing a human-readable cause identifying the sport or court deactivation in `cancellation_reason`, and restoring daily quotas.
  4. Write audit rows to `audit_logs`.
  5. Insert one `BOOKING_CANCELLED_BY_ADMIN` email per affected student, carrying that same reason, into `email_outbox` **in the same transaction**.

  With `?preview=true` the same query runs without writing and returns `affected_bookings_count` and `affected_students_count`, so Courts & spots can say "Close court & cancel 3 bookings" before saving.
- **Court Creation (`POST /api/v1/admin/venues`):** Must lock the parent `sports` row and reject creation under an inactive sport. These sport and court locks serialise with booking transactions, which take the same `users` -> `sports` -> `venues` order and recheck both active flags after locking (§2).

## 4. Admin Override (`POST /api/v1/admin/bookings/{id}/override`; Super admin or Reception admin)
- **Concurrent booking-state transitions:** Student self-cancellation and staff `CANCEL`/`NO_SHOW` must lock the same booking row (`SELECT ... FOR UPDATE`) and recheck `status = 'CONFIRMED'` inside the transaction before changing it (`UNDO_NO_SHOW` likewise locks the row, after its §2 locks, and rechecks `status = 'NO_SHOW'`). Exactly one transition may succeed; the losing self-cancel returns `400 CANCELLATION_WINDOW_CLOSED`, and the losing staff override returns `400 INVALID_OVERRIDE`. Apply the status change, audit record, and any outbox insert atomically so quota restoration and email enqueueing occur at most once.
- `NO_SHOW` (**optional staff action**, one player at a time; `reason` optional): Valid when `booking.status == 'CONFIRMED'`, `booking_date == today_ist`, and `now_ist >= start_time + settings.no_show_after_mins` (default `10`; earlier returns `400 NO_SHOW_TOO_EARLY`). It can be marked during the slot, or later the same day for record accuracy.
  - Sets `status = 'NO_SHOW'`, `no_show_at = now`, `no_show_by = staff user id`, and records in `audit_logs`.
  - **Frees the spot:** `booked_count` drops by one, so another student can book that spot for the rest of the slot — but only while `end_time - now_ist >= walk_in_cutoff_mins` (§2 step 5). After that the slot shows `past`.
  - Does **not** restore the student's daily quota. No email is sent (it is not one of the email triggers in [business-rules.md Rule 7](../01-product/business-rules.md)). The UI shows an undo toast.
- `UNDO_NO_SHOW`: Valid when `booking.status == 'NO_SHOW'` and the slot is still running (`now_ist < end_time`; otherwise `400 INVALID_OVERRIDE`). Because it adds a `CONFIRMED` booking back, it takes the same `users` -> `sports` -> `venues` locks as §2 (then the booking row), then:
  - if the student now holds another `CONFIRMED` booking in this slot → `409 ALREADY_BOOKED_THIS_SLOT`;
  - if `taken >= capacity` (someone booked the freed spot) → `409 SLOT_FULL`;
  - otherwise sets `status = 'CONFIRMED'` with the lowest free `spot_no` (which may differ from the original), clears `no_show_at` / `no_show_by`, and records in `audit_logs`. The quota is unchanged (`NO_SHOW` and `CONFIRMED` both count).
- `CANCEL` (one player's booking): Valid only when `booking.status == 'CONFIRMED'` and `end_time > now_ist` with a non-empty `reason` (otherwise `400 INVALID_OVERRIDE`). Sets `CANCELLED_BY_ADMIN`, persists the request's `reason` in `cancellation_reason`, frees the spot (after the slot has started, re-offered only while `end_time - now_ist >= walk_in_cutoff_mins`), restores quota, records in `audit_logs`, and inserts an `email_outbox` row (the existing admin-cancellation email) carrying the same reason in the same transaction.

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
- Staff (`super_admin`, `reception_admin`, `view_only`) have no `verified_until` and never expire.
- `PATCH /api/v1/admin/users/{id}/verification` must lock the `users` row (`SELECT ... FOR UPDATE`) to serialize against concurrent bookings (which lock the same row first — §2). Whenever `verified_until` changes, clear `expiry_reminder_sent_at`. If `verified_until` is shortened (directly or via `program_id`/`admission_year` recomputation), immediately transition the student's `CONFIRMED` bookings dated after the new `verified_until` to `CANCELLED_BY_ADMIN` with `cancellation_reason = 'VERIFICATION_EXPIRED'`, restore quota, and queue cancellation emails carrying that reason; if shortened to `< today_ist`, also transition `verification_status` to `EXPIRED` immediately.
- Revoking access and deleting a student's ID photos also lock the `users` row first, then cancel the student's `CONFIRMED` bookings with `end_time > now_ist` in the same transaction ([api-design.md](./api-design.md)).

## 6. Scheduled Jobs (worker container, IST)
Run by the single `worker` process ([system-architecture.md](./system-architecture.md)); each job is idempotent and takes a PostgreSQL advisory lock so it never runs twice concurrently.
- **Expiry reminder (daily ≈00:05):** For `APPROVED` students with `verified_until = today_ist + expiry_reminder_days` and `expiry_reminder_sent_at` unset for this `verified_until`, insert a reminder into `email_outbox` and stamp `expiry_reminder_sent_at`.
- **Expiry sweep (daily ≈00:05):** Set `verification_status = 'EXPIRED'` for students with `verified_until < today_ist`; transition each `CONFIRMED` booking dated after `verified_until` to `CANCELLED_BY_ADMIN` with `cancellation_reason = 'VERIFICATION_EXPIRED'`, which restores quota. Do not enqueue a cancellation email on the expiry day.
- **Email sender (every few seconds):** Claim `PENDING` `email_outbox` rows with `SELECT ... FOR UPDATE SKIP LOCKED`, send via SMTP, mark `SENT`, or back off exponentially and mark `FAILED` after `EMAIL_MAX_ATTEMPTS`. Sending is throttled by `EMAIL_MAX_PER_MINUTE` / `EMAIL_DAILY_LIMIT` to stay under the Google Workspace limit (~2,000 messages/day per mailbox).
