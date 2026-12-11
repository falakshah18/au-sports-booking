# REST API Specification (FastAPI — `/api/v1`)

> All mutating requests (`POST`/`PATCH`/`DELETE`, except `POST /auth/google`) must send the `X-CSRF-Token` header matching the `csrf_token` cookie (see [auth.md](./auth.md)); otherwise `403 CSRF_FAILED`. All errors use the `{ "error_code", "message" }` envelope ([error-handling.md](../04-engineering/error-handling.md)).

## Access by Role
Roles: `student`, `super_admin` (**SA**), `reception_admin` (**RA**), `view_only` (**VO**). The capability matrix is in [permissions.md](./permissions.md). Each admin endpoint below is tagged with the roles that may call it:
- **[All staff]** — SA, RA, VO
- **[SA, RA]** — Super admin and Reception admin
- **[ID approvers]** — the roles listed in `system_settings.id_approver_roles` (default SA + RA; SA is always included)
- **[SA]** — Super admin only

Each tag is backed by a permission constant from [permissions.md §4](./permissions.md) (for example, the **[SA, RA]** booking actions need `MANAGE_BOOKINGS`). The server reads the role from the database on every request and checks it against the endpoint's tag; any other role gets `403 FORBIDDEN_ROLE`. Students get `403 FORBIDDEN_ROLE` on every `/admin/*` endpoint. Staff get it on the student-only endpoints marked below, because staff do not book courts or upload ID cards. Hiding a button in the UI is never the only check ([security.md](../04-engineering/security.md)).

## Health & Auth
- `GET /health` — Service & PostgreSQL readiness check (`SELECT 1`)
- `POST /auth/google` — Verify Google ID token (`@ahduni.edu.in`), set `HttpOnly` JWT cookie and `csrf_token` cookie. A first-time sign-in listed in `SUPER_ADMIN_EMAILS` becomes `super_admin`; a staff member added on Staff & roles gets the role they were given ([auth.md](./auth.md))
- `POST /auth/logout` — Clear session and CSRF cookies
- `GET /me` — Current user profile, `role`, `verification_status`, `verified_until`, `program`, `admission_year`, `onboarding_complete`, and active `settings` (`opening_time`, `closing_time`, `slot_duration_mins`, `block_granularity_mins`, `quota_scope`, `max_courts_per_day`, `enable_self_cancellation`, `self_cancel_cutoff_mins`, `advance_booking_days`, `no_show_after_mins`). For staff it also returns `permissions`: the actions this person may use, computed by the server from the role matrix and `id_approver_roles`. The UI uses `permissions` only to hide navigation and actions; the server still checks every request.
- `GET /programs` — Active academic programs (`id`, `name`, `duration_years`) for the onboarding dropdown and for correcting a student's programme on ID checks
- `POST /me/onboarding` — **Students only.** Upload `multipart/form-data` (`program_id`, `admission_year`, `consent=true`, `front_image`, `back_image`; `JPEG`/`PNG`/`WebP`, max `5 MB` each). The server re-encodes each image to WebP, strips metadata, stores it privately outside the public web root (replacing any previous photos), and sets/resets `verification_status = 'PENDING'` (returns `400 INVALID_ID_CARD_FILE` on invalid type/size, `400 INVALID_ONBOARDING` on a missing/inactive program, implausible admission year, or missing consent)

## Student Booking
- `GET /sports` — Active sports (including any quota/duration overrides) and their active courts with `capacity`
- `GET /slots?sport_id={id}&date=YYYY-MM-DD` — Availability grid for `date` computed using server-authoritative `now_ist` (defaults to `today_ist`; rejects dates outside `advance_booking_days`). Polled by the client every 10–15 s. Returns each active court (`venue_id`, `name`, `capacity`) with its `slots[]`. Each slot has:
  - `start`, `end` — ISO 8601 times in IST
  - `capacity`, `booked_count` (`CONFIRMED` bookings only; no-shows and cancellations do not count), `spots_left` (`max(capacity - booked_count, 0)`)
  - `state` — `open` | `last` | `full` | `mine` | `blocked` | `limit` | `past` (how it is derived: [booking-engine.md §1](./booking-engine.md)). `last` is used only when `capacity > 1` and exactly one spot is left. Whole-court venues (`capacity = 1`) never use `last`; the UI labels their `open` / `full` slots Available / Booked.
  - `is_mine`, `my_booking_id` — the caller's own `CONFIRMED` booking in this slot, else `false` / `null`
  - `block_reason` — the admin block's reason (e.g. "Practice") when `state = blocked`, else `null`

  **Counts only:** this response never contains other students' names, emails, or ids.
  ```json
  { "start": "2026-12-11T17:00:00+05:30", "end": "2026-12-11T18:00:00+05:30",
    "capacity": 4, "booked_count": 3, "spots_left": 1, "state": "last",
    "is_mine": false, "my_booking_id": null, "block_reason": null }
  ```
  The **Invite friends** link (`/book?sport=<id>&venue=<id>&start=<iso>`) needs no extra endpoint: the page loads `GET /slots` for that sport and the link's date, then highlights the slot. Each friend books their own spot with `POST /bookings`, so quotas and ID verification apply to everyone.
- `GET /me/quota/today` — Used vs. available quotas for today (or `?date=YYYY-MM-DD`)
- `POST /bookings` — **Students only.** Body `{ "venue_id", "start_time", "end_time" }`; the client never sends `spot_no`. Atomically books **one spot** in the slot ([booking-engine.md §2](./booking-engine.md)) and returns `201 Created` with the booking plus the slot's `booked_count` and `capacity`. `booking_date` is derived server-side in IST. Errors: `409 SLOT_UNAVAILABLE` (court inactive or slot blocked), `400 INVALID_WINDOW`, `403 ACCOUNT_UNVERIFIED` (including `booking_date > verified_until`), `409 ALREADY_BOOKED_THIS_SLOT` (the student already has a spot in this slot), `409 QUOTA_EXCEEDED`, and `409 SLOT_FULL` (the last spot went between viewing and confirming).
- `GET /me/bookings` — Active and historical bookings. Upcoming bookings include the slot's `booked_count` and `capacity` (for "You + 2 others"); counts only.
- `POST /bookings/{id}/cancel` — **Students only**, own bookings only (another student's booking returns `404 NOT_FOUND`). Self-cancellation (`>= self_cancel_cutoff_mins` before start or within 3-minute `created_at` grace window while `now_ist < start_time`; optional `{ "reason" }`; returns `403 FEATURE_DISABLED` if disabled or `400 CANCELLATION_WINDOW_CLOSED` if past cutoff). Cancels only this spot; it is free for others straight away.

## Admin Operations

### Home & Numbers
- **[All staff]** `GET /admin/home` — Data for the staff Home page, polled like other live views. Returns the "Needs you now" cards — `ids_waiting` (count of `PENDING` students waiting for an ID check), `starting_soon` (games in the next slot: court, start, `booked_count` / `capacity`), `upcoming_blocks` (the next few blocks: courts, time, reason) — and `today` numbers (for example bookings today, players on court now, no-shows today, spots still free today). Cards the caller's role cannot act on are left out: `ids_waiting` only for ID approvers, `upcoming_blocks` only for SA.
- **[All staff]** `GET /admin/analytics?from_date=YYYY-MM-DD&to_date=YYYY-MM-DD` — Feeds the monthly charts on History & export. Returns `pending_approvals_count`, monthly totals, breakdowns by court, hour, and day of week, peak & low-usage hours, minute-based court utilization % that accounts for capacity (`booked_mins / (capacity × (operating_mins - blocked_mins))`, see [booking-engine.md §1](./booking-engine.md)), no-show counts, active users/month, and new first-time users/month

### Today & Bookings
- **[All staff]** `GET /admin/bookings/today?date=YYYY-MM-DD&sport_id=` — Today board for `date` (defaults to `today_ist`), polled every ~10 s. For each court and slot: `start`, `end`, `capacity`, `booked_count`, `spots_left`, `block_reason`, `no_show_allowed_from` (`start + no_show_after_mins`), and `players[]` (same fields as the roster below). View only users get the same data; the UI shows no actions to them.
- **[All staff]** `GET /admin/bookings/roster?venue_id={id}&start=<ISO>` — Roster for one court and slot (the roster panel on desktop, the "Who's playing" sheet on mobile). Same slot fields as above, plus `players[]`: `booking_id`, `user_id`, `full_name`, `email`, `program`, `admission_year`, `status` (`CONFIRMED` | `NO_SHOW`), `no_show_at`, `created_at`. Cancelled bookings are not listed (they appear in history). Unknown court returns `404 NOT_FOUND`.
- **[SA, RA]** `POST /admin/bookings/{id}/override` — Body `{ "action": "CANCEL" | "NO_SHOW" | "UNDO_NO_SHOW", "reason": "..." }`. Full rules in [booking-engine.md §4](./booking-engine.md); every action is audit-logged.
  - `NO_SHOW` — only for a `CONFIRMED` booking dated today, and only from `start_time + no_show_after_mins` (else `400 NO_SHOW_TOO_EARLY`). Frees that player's spot for the rest of the slot (bookable by others only while the walk-in cutoff allows); does not restore the student's quota; no email.
  - `UNDO_NO_SHOW` — only for a `NO_SHOW` booking while the slot is still running (`now_ist < end_time`, else `400 INVALID_OVERRIDE`). Gives the player a spot again; returns `409 SLOT_FULL` if the freed spot has since been booked.
  - `CANCEL` — cancels one player's `CONFIRMED` booking before it ends. `reason` is required (`400 INVALID_OVERRIDE` if missing) and is shown to the student; restores quota and queues the admin-cancellation email.
- **[SA, RA]** `POST /admin/bookings/manual` — **Optional** endpoint to book on behalf of an approved student (`user_id` must be a student) for **any future date** up to their `verified_until` (bypasses `advance_booking_days`; enforces quota unless `bypass_quota: true`). Uses the same capacity transaction as `POST /bookings`, so it can return `409 SLOT_FULL`, `409 ALREADY_BOOKED_THIS_SLOT`, or `409 SLOT_UNAVAILABLE`; `201 Created`.

### ID Checks
- **[ID approvers]** `GET /admin/users?status=PENDING|APPROVED|REVOKED|EXPIRED&expiring_within_days=&q=...` — Searchable list of **students** (staff are listed on Staff & roles instead), including program, admission year, and `verified_until`
- **[ID approvers]** `POST /admin/users/bulk-approve` — Body `{ "user_ids": [...], "verified_until": "YYYY-MM-DD" | null }`. Computes each user's `verified_until` from the configured limits ([booking-engine.md §5](./booking-engine.md)); an explicit `verified_until` overrides. Users with no computable expiry and no override are **not approved** and are returned in `needs_verified_until[]`. Queues approval emails.
- **[ID approvers]** `PATCH /admin/users/{id}/status` — Set `APPROVED` (same expiry computation, optional `verified_until`) or `REVOKED` (with `reason`; queues revocation email). Rejecting an ID card uses `REVOKED`; the `reason` is what the student sees on the "Photos not accepted" screen and in the email.
- **[ID approvers]** `PATCH /admin/users/{id}/verification` — Correct `program_id` / `admission_year` and/or set or extend `verified_until` (an `EXPIRED` user extended into the future returns to `APPROVED`)
- **[ID approvers]** `GET /admin/users/{id}/id-card/{side}` — Authenticated stream of a student's `front` or `back` ID card image (WebP); `404 NOT_FOUND` if `{id}` is not a student with photos
- **[SA]** `DELETE /admin/users/{id}/id-card` — Delete a student's stored ID card photos on request (user returns to needing onboarding; audit-logged)

### Block Courts
- **[SA]** `GET /admin/blocks?venue_id=&from_date=&to_date=` — List existing admin blocks
- **[SA]** `POST /admin/blocks/preview` & `POST /admin/blocks` — Preview conflicts and create blocks. Body: `venue_ids[]`, `start_time`, `end_time` (`HH:MM`), `reason`, and **either** `dates[]` **or** `recurrence: { "weekdays": [0-6], "from_date", "to_date" }` (span `<= max_block_series_days`, else `400 INVALID_BLOCK_RANGE`). Recurring blocks share a `recurrence_group_id`. The preview returns the affected bookings with `affected_bookings_count` and `affected_students_count` (so the button can say "Block & cancel 5 bookings"). Creating a block cancels **every spot** in overlapping bookings and queues one email per affected student ([booking-engine.md §3](./booking-engine.md)). Returns `201 Created`.
- **[SA]** `PATCH /admin/blocks/{id}?scope=single|series` — Edit a single block or an entire `recurrence_group_id` series' time/reason (returns the same conflict preview and, on confirm, auto-cancels and emails overlapping future bookings)
- **[SA]** `DELETE /admin/blocks/{id}?scope=single|series` — Remove a single block or an entire `recurrence_group_id` series

### Booking Rules, Courts & Spots, Programmes
- **[SA]** `GET /admin/settings` & `PATCH /admin/settings` — Read and live-update `system_settings` (allows any `opening_time < closing_time`, warns if active future bookings exist today when changing hours or `slot_duration_mins`; expiry settings may be set back to `null`). Includes `no_show_after_mins` (`>= 0`) and `id_approver_roles` (must contain `super_admin` and may add `reception_admin`; anything else is `400 INVALID_SETTINGS`).
- **[SA]** `GET /admin/sports` — All sports with all their courts, including inactive ones (`capacity`, `is_active`), for Courts & spots
- **[SA]** `POST /admin/sports` & `PATCH /admin/sports/{id}` — Create (`201`), rename, set `daily_quota_override` / `slot_duration_override`, or toggle `is_active`
- **[SA]** `POST /admin/venues` & `PATCH /admin/venues/{id}` — Create (`201`), rename, set `capacity` (integer `>= 1`; `1` = whole court), or toggle `is_active` for courts. A new capacity applies to new bookings only; lowering it never cancels existing bookings (the slot just shows full). Deactivating a court hides it from new bookings but does not cancel existing ones; to cancel them with a reason, create a block. Capacity changes are audit-logged.
- **[SA]** `GET /admin/programs`, `POST /admin/programs` & `PATCH /admin/programs/{id}` — List, create (`201`), rename, change `duration_years`, or toggle `is_active` for academic programs

### Staff & Roles
- **[SA]** `GET /admin/staff` — All staff: `id`, `email`, `full_name` (`null` until first sign-in), `role`, `last_sign_in_at` (`null` = not signed in yet), `created_at`
- **[SA]** `POST /admin/staff` — Body `{ "email", "role" }`, where `role` is `super_admin` | `reception_admin` | `view_only` and defaults to `view_only` (least privilege) if omitted. The email must be `@ahduni.edu.in` (else `403 DOMAIN_RESTRICTED`); an email that is already staff returns `409 ALREADY_STAFF`. Creates the pre-created `users` row ([database.md](./database.md)), or switches an existing student account to the staff role. The person gets the role at their first Google sign-in, with no ID upload. `201 Created`.
- **[SA]** `PATCH /admin/staff/{id}` — Body `{ "role" }`. Changes a staff member's role.
- **[SA]** `DELETE /admin/staff/{id}` — Removes staff access (the account goes back to `role = 'student'`, `verification_status = 'PENDING'`; an unused pre-created row is deleted).
- **Last Super admin protection:** `PATCH` and `DELETE` lock all `super_admin` rows (`SELECT ... FROM users WHERE role = 'super_admin' FOR UPDATE`) and count those who have signed in at least once. A change that would leave none — including demoting or removing yourself when you are the last one — is refused with `409 LAST_SUPER_ADMIN`. The lock stops two Super admins from demoting each other at the same moment.
- `{id}` must be a staff member, else `404 NOT_FOUND`. All staff changes are audit-logged with before/after values and take effect on the person's next request (the role is read from the database). These endpoints replace the old `PATCH /admin/users/{id}/role` (student ↔ admin) endpoint, which is removed.

### History & Activity Log
- **[All staff]** `GET /admin/bookings/history?user_id=&sport_id=&venue_id=&status=&from_date=&to_date=&q=&page=1&page_size=25&format=json|csv|xlsx` — Paginated historical log (`items`, `total`, `page`, `page_size`, plus `user_summary` when `user_id` is filtered) with JSON, CSV, and Excel (`.xlsx` via `openpyxl`) export. Rows include `status` (including `NO_SHOW`), `cancellation_reason`, and when and by whom a no-show was marked. View only users can view and download.
- **[SA]** `GET /admin/audit-logs?actor_id=&action_type=&from_date=&to_date=&page=1&page_size=25` — Paginated, searchable Activity log
