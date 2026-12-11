# REST API Specification (FastAPI — `/api/v1`)

> All mutating requests (`POST`/`PATCH`/`DELETE`, except `POST /auth/google`) must send the `X-CSRF-Token` header matching the `csrf_token` cookie (see [auth.md](./auth.md)); otherwise `403 CSRF_FAILED`.

## Health & Auth
- `GET /health` — Service & PostgreSQL readiness check (`SELECT 1`)
- `POST /auth/google` — Verify Google ID token (`@ahduni.edu.in`), set `HttpOnly` JWT cookie and `csrf_token` cookie; auto-promotes emails in `ADMIN_EMAILS`
- `POST /auth/logout` — Clear session and CSRF cookies
- `GET /me` — Current user profile, `verification_status`, `verified_until`, `program`, `admission_year`, `onboarding_complete`, and active `settings` (`opening_time`, `closing_time`, `slot_duration_mins`, `block_granularity_mins`, `quota_scope`, `max_courts_per_day`, `enable_self_cancellation`, `self_cancel_cutoff_mins`, `advance_booking_days`)
- `GET /programs` — Active academic programs (`id`, `name`, `duration_years`) for the onboarding dropdown
- `POST /me/onboarding` — Upload `multipart/form-data` (`program_id`, `admission_year`, `consent=true`, `front_image`, `back_image`; `JPEG`/`PNG`/`WebP`, plus `HEIC`/`HEIF` as a backend fallback via `pillow-heif`, max `5 MB` each). Rejects already-`APPROVED` students (`400 INVALID_ONBOARDING`). The server re-encodes each image to WebP, strips metadata, stores it privately outside the public web root (replacing any previous photos only after the DB commit succeeds), and sets/resets `verification_status = 'PENDING'` (returns `400 INVALID_ID_CARD_FILE` on invalid type/size, `400 INVALID_ONBOARDING` on an already-approved user, missing/inactive program, implausible admission year, or missing consent)

## Student Booking
- `GET /sports` — Active sports (including any quota/duration overrides) and venues
- `GET /slots?sport_id={id}&date=YYYY-MM-DD` — Availability grid for `date` computed using server-authoritative `now_ist` (defaults to `today_ist`; rejects dates outside `advance_booking_days`; no other students' PII). Polled by the client every 10–15 s.
- `GET /me/quota/today` — Used vs. available quotas for today (or `?date=YYYY-MM-DD`)
- `POST /bookings` — Atomic slot reservation (`201 Created`; `booking_date` derived server-side in IST; rejected with `403 ACCOUNT_UNVERIFIED` if `booking_date > verified_until`)
- `GET /me/bookings` — Active and historical bookings
- `POST /bookings/{id}/cancel` — Self-cancellation (`>= self_cancel_cutoff_mins` before start or within 3-minute `created_at` grace window while `now_ist < end_time`; optional `{ "reason" }`; returns `403 FEATURE_DISABLED` if disabled or `400 CANCELLATION_WINDOW_CLOSED` if past cutoff)

## Admin Operations
- `GET /admin/settings` & `PATCH /admin/settings` — Read and live-update `system_settings` (allows any `opening_time < closing_time`, warns if active future bookings exist today when changing hours or `slot_duration_mins`; expiry settings may be set back to `null`)
- `GET /admin/users?status=PENDING|APPROVED|REVOKED|EXPIRED&expiring_within_days=&q=...` — Searchable user list (includes program, admission year, `verified_until`)
- `POST /admin/users/bulk-approve` — Body `{ "user_ids": [...], "verified_until": "YYYY-MM-DD" | null }`. Computes each user's `verified_until` from the configured limits ([booking-engine.md §5](./booking-engine.md)); an explicit `verified_until` overrides. Users with no computable expiry and no override are **not approved** and are returned in `needs_verified_until[]`. Queues approval emails.
- `PATCH /admin/users/{id}/status` — Set `APPROVED` (same expiry computation, optional `verified_until`) or `REVOKED` (with `reason`; queues revocation email)
- `PATCH /admin/users/{id}/verification` — Correct `program_id` / `admission_year` and/or set or extend `verified_until` (an `EXPIRED` user extended into the future returns to `APPROVED`)
- `GET /admin/users/{id}/id-card/{side}` — Admin-only authenticated stream of student's `front` or `back` ID card image (WebP)
- `DELETE /admin/users/{id}/id-card` — Delete a student's stored ID card photos on request (user returns to needing onboarding; audit-logged)
- `PATCH /admin/users/{id}/role` — Promote or demote user (`{ "role": "student" | "admin" }`, blocks self-demotion)
- `GET /admin/programs`, `POST /admin/programs` & `PATCH /admin/programs/{id}` — List, create (`201`), rename, change `duration_years`, or toggle `is_active` for academic programs
- `GET /admin/bookings/today?date=YYYY-MM-DD` — Floor view for `date` (defaults to `today_ist`) with student `full_name` and `@ahduni.edu.in` `email`; polled every ~10 s
- `POST /admin/bookings/manual` — **Optional** admin endpoint to book on behalf of an approved `user_id` for **any future date** up to their `verified_until` (bypasses `advance_booking_days`; enforces quota unless `bypass_quota: true`; checks slot/block conflicts; `201 Created`)
- `POST /admin/bookings/{id}/override` — Body `{ "action": "CANCEL" | "NO_SHOW", "reason": "..." }`; `CANCEL` restores quota & queues an email to the student, `NO_SHOW` releases slot without restoring quota
- `GET /admin/blocks?venue_id=&from_date=&to_date=` — List existing admin blocks
- `POST /admin/blocks/preview` & `POST /admin/blocks` — Preview conflicts and create blocks. Body: `venue_ids[]`, `start_time`, `end_time` (`HH:MM`), `reason`, and **either** `dates[]` **or** `recurrence: { "weekdays": [0-6], "from_date", "to_date" }` (span `<= max_block_series_days`, else `400 INVALID_BLOCK_RANGE`). Recurring blocks share a `recurrence_group_id`. Returns `201 Created`.
- `PATCH /admin/blocks/{id}?scope=single|series` — Edit a single block or an entire `recurrence_group_id` series' time/reason (returns conflict warning/preemption preview and auto-cancels/emails overlapping future bookings on confirm)
- `DELETE /admin/blocks/{id}?scope=single|series` — Remove a single block or an entire `recurrence_group_id` series
- `POST /admin/sports` & `PATCH /admin/sports/{id}` — Create (`201`), rename, set `daily_quota_override` / `slot_duration_override`, or toggle `is_active`. Deactivating (`is_active = false`) locks the sport's `venues` rows (`ORDER BY id FOR UPDATE`) and auto-cancels future `CONFIRMED` bookings (`end_time > now_ist`) as `CANCELLED_BY_ADMIN`, restores quotas, logs to `audit_logs`, and queues cancellation emails.
- `POST /admin/venues` & `PATCH /admin/venues/{id}` — Create (`201`), rename, or toggle `is_active` for courts/venues. Deactivating (`is_active = false`) locks the `venues` row (`FOR UPDATE`) and auto-cancels future `CONFIRMED` bookings (`end_time > now_ist`) as `CANCELLED_BY_ADMIN`, restores quotas, logs to `audit_logs`, and queues cancellation emails.
- `GET /admin/analytics?from_date=YYYY-MM-DD&to_date=YYYY-MM-DD` — Returns `pending_approvals_count`, monthly totals, breakdowns by court, hour, and day of week, peak & low-usage hours, minute-based court utilization % (`booked_mins / (operating_mins - blocked_mins)`), active users/month, and new first-time users/month
- `GET /admin/bookings/history?user_id=&sport_id=&venue_id=&status=&from_date=&to_date=&q=&page=1&page_size=25&format=json|csv|xlsx` — Paginated historical log (`items`, `total`, `page`, `page_size`, plus `user_summary` when `user_id` is filtered) with JSON, CSV, and Excel (`.xlsx` via `openpyxl`) export
- `GET /admin/audit-logs?actor_id=&action_type=&from_date=&to_date=&page=1&page_size=25` — Paginated, searchable admin audit log
