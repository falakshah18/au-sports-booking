# Backend code reference

This is the reference for the backend in `backend/`. It is for the developers who take the code over. It says what each part is for, which HTTP routes exist, which tables and settings there are, and what runs in the background.

It was written on 20 Dec 2026 by reading the code on `main`, not by copying the other documents. It was updated on 22 Dec 2026 for the branch `feat/au-native-final` (the privacy notice Super admins edit, the rewritten built-in terms, and the University always named "Ahmedabad University" in what users read), and again for the product owner's decision of 22 Dec 2026 that everyone agrees again whenever the terms or the privacy notice change (migration `0028`), and on 23 Dec 2026 for the fixes from the live rater tests (`409 SETTINGS_CHANGED`, `409 BOOKING_ALREADY_CANCELLED`, ID photo checks, staff and sport name rules, the Excel exports; no new migration). Where a longer explanation already exists, the text links to it. The other documents explain why a rule exists. This one says where the code for it is.

The latest Alembic migration is `0028`. The API serves 52 routes under `/api/v1`, one of them (`POST /api/v1/internal/tick`) only when it is configured. Two more routes outside `/api/v1` serve the link previews of Invite friends links (`GET /invite` and `GET /invite/card.jpg`).

## How to read this document

- Module names are written the way Python imports them, without the `app.` prefix in tables (`services.bookings` is `app/services/bookings.py`).
- The module tables list public functions and classes only (names that do not start with `_`). Methods are listed for classes that do work (senders, workers, verifiers). Pydantic schemas and ORM models are listed as classes without their fields: read the file for the fields.
- "Raises" in the module tables is what the function raises itself: API error codes (see [Error codes](#error-codes)) and exception classes. A function that only calls another function that raises shows `-`. Read the called function.
- "Called by" is derived from imports inside `backend/app`. It does not include tests or calls from the same module. It shows at most four callers.
- A route handler is not described twice. The [route table](#http-routes) is the reference for handlers in `api/v1/`.

## Layout of `backend/`

| Path | What is there |
|---|---|
| `app/` | The application. Every package is described below. |
| `alembic/` and `alembic.ini` | Database migrations (`alembic/versions/0001` to `0028`). `alembic/env.py` reads the owner-role URL through `app.db.migration_url`. |
| `tests/` | The test suite: `unit/`, `integration/`, `services/`, `authz/`, `concurrency/`, `email/` (golden email files), `flows/`. Shared helpers: `conftest.py`, `factories.py`, `fake_google.py`, `fake_smtp.py`, `fake_email.py`, `imaging.py`. See [testing-strategy.md](../../docs/04-engineering/testing-strategy.md). |
| `scripts/` | Operations scripts that are not part of the app: `idcard_orphans.py` (read-only check of the photo folder) and `loadtest_seed.py` (data for the load test). See [Command-line tools](#command-line-tools). |
| `Dockerfile` | Two stages: a builder that runs `uv sync --locked`, and a `python:3.13-slim-bookworm` runtime with `TZ=Asia/Kolkata` and `MALLOC_ARENA_MAX=2` (26 Dec 2026: with glibc's default of up to 8 malloc arenas per CPU, repeated ID photo uploads grew the api from 139 to 369 MiB, not a leak; with 2 it stayed near 275 MiB). |
| `pyproject.toml`, `uv.lock` | Dependencies (Python 3.13 only) and tool settings for `ruff` (line length 100) and `mypy` (strict). |

## How a request is handled

`app/main.py` builds the FastAPI app in `create_app()` and mounts `app/api/v1/router.py` under `/api/v1`, and the link-preview router `app/api/invite.py` at the root. Middleware runs in this order, outermost first:

1. `RequestIdMiddleware` (`core.request_id`): reuses a valid incoming `X-Request-ID` or makes one, and echoes it on the response.
2. `AccessLogMiddleware` (`core.logging`): one JSON log line per request.
3. `SecurityHeadersMiddleware` (`middleware.security_headers`): CSP, `nosniff`, `Referrer-Policy`, `Cross-Origin-Resource-Policy`, `X-Frame-Options: DENY` and `Cache-Control: no-store` unless the route set its own, plus HSTS (`max-age=31536000; includeSubDomains`) when `COOKIE_SECURE` is true; on every answer, errors included.
4. `CORSMiddleware`: allows the `CORS_ORIGINS` list, with cookies; methods `GET`, `POST`, `PATCH`, `DELETE`.
5. `UnhandledExceptionMiddleware` (`core.errors`): turns an unexpected error into the generic `500 SERVER_ERROR` envelope.
6. `CsrfMiddleware` (`middleware.csrf`): origin check and signed double-submit token on every write. `POST /api/v1/auth/google` skips the token check only. `POST /api/v1/internal/tick` skips both.
7. `BodySizeLimitMiddleware` (`middleware.body_size`): 1 MiB for every request, 15 MiB for `POST /api/v1/me/onboarding`. Over the limit gives `413`.
8. The route. Dependencies resolve the user (`auth.dependencies.get_current_user`, read from PostgreSQL on every request), check the role or permission, and apply the rate limit.

On start-up (`lifespan` in `main.py`) the app:

- refuses to run if any route under `/api/v1/admin` has no `require_permission` dependency (`auth.permissions.assert_admin_routes_protected`);
- checks that `ID_CARD_STORAGE_DIR` exists or can be created and is writable, and that WebP encoding and HEIC reading work (`storage.id_cards.ensure_storage_dir`, `services.id_card_images.check_image_support`);
- creates the database engine (pool of 5, 10 overflow, `pool_pre_ping`, `jit = off`);
- logs a warning if no `super_admin` exists and `SUPER_ADMIN_EMAILS` is empty;
- builds the tick runner when `TICK_AUDIENCE` and `TICK_CALLER_EMAIL` are set.

The interactive API docs (`/api/v1/docs` and `/api/v1/openapi.json`) exist only when `APP_ENV` is not `production`.

Code layers, from the outside in: `api/v1` handlers parse input and call a service; `services` hold the rules and commit; `repositories` hold queries and never commit; `models` map tables; `schemas` define request and response bodies. Handlers do not compare role names. They declare a permission instead.

## HTTP routes

All paths start with `/api/v1`, except the two link-preview routes at the end. "Signed in" means any valid session, student or staff. Permissions are listed in [Roles and permissions](#roles-and-permissions). Every write also needs the CSRF header unless noted.

### Public and session

| Method | Path | Who | Handler | Purpose |
|---|---|---|---|---|
| GET | `/health/live` | Anyone | `health.health_live` | Liveness. Does not touch the database. Not in the OpenAPI schema. |
| GET | `/health` | Anyone | `health.health_ready` | Readiness: runs `SELECT 1` with a 2 second deadline. `503` with `status: unavailable` if it fails. The result is reused for 5 seconds (`HEALTH_CACHE_SECONDS`) and probes that arrive during a check share it, so a flood opens at most one database session per 5 seconds per instance. Not in the OpenAPI schema. |
| POST | `/auth/google` | Anyone (no CSRF token, origin still checked) | `auth.google_sign_in` | Check the Google ID token, apply the account rules, find or create the user, set the `__session` and `csrf_token` cookies and return the same body as `GET /me`. Rate limited per email and per IP. |
| POST | `/auth/logout` | Anyone | `auth.logout` | Expire both cookies; answers `204`. |
| GET | `/privacy` | Anyone, signed in or not | `privacy.read_privacy` | The current privacy notice: the text a Super admin last published, or `body: null` with version `built-in` before the first publication (the page then shows its built-in notice). Sent with `Cache-Control: no-store`, so a new version shows on the next visit. |

### Signed-in user (student, or staff booking for themselves)

| Method | Path | Who | Handler | Purpose |
|---|---|---|---|---|
| GET | `/me` | Signed in | `me.read_me` | Who the caller is, where the app should route them, their permissions and the booking settings the screens need. Re-issues the CSRF cookie if it is missing. |
| POST | `/me/terms` | Student, Admin, Super admin | `me.post_terms` | Record that the caller accepted the current rules and regulations version and (since 22 Dec 2026) the current privacy notice version: the body carries `terms_version` and `privacy_version`, and either one stale is `400 INVALID_ONBOARDING`. Rate limited (10 per hour). |
| POST | `/me/onboarding` | Students only | `me.post_onboarding` | Upload consent and the two ID card photos (multipart). Photos are checked, re-encoded to WebP and stored. Puts the student in the ID check queue. Rate limited (10 per hour). The route ends its dependencies' read transaction (`commit`) before it reads the photos, so a slow phone connection holds no pooled connection and cannot outlast Postgres' 30 s idle-in-transaction limit (25 Dec 2026); every other route with a body declares it, and FastAPI reads a declared body before the dependencies touch the session. It then takes one of `MAX_UPLOADS_IN_PROGRESS` (8) upload slots per process, held until it answers: with none free it answers `503 SERVICE_UNAVAILABLE` (the decode wait's "try again in a minute") at once, before any of the photos is read, because each upload in progress holds up to about 27 MiB (its body spooled to `/tmp`, which is memory on Cloud Run, and both photos in memory) and 80 at once killed a 1 GiB instance (25 Dec 2026). A phone that drops off mid-upload is a `400 INVALID_ONBOARDING`, not a logged 500. |
| GET | `/me/bookings` | Signed in | `me_bookings.read_my_bookings` | The caller's own upcoming and past bookings. |
| GET | `/me/quota/today` | Signed in | `me_bookings.read_my_quota` | Daily quota used and left for a date (default today). |
| GET | `/terms` | Signed in | `terms.read_terms` | The current rules and regulations text and version. |
| GET | `/sports` | Signed in | `slots.read_sports` | Active sports with their active courts. |
| GET | `/slots` | Signed in | `slots.read_slots` | Availability grid for one sport and date. Never says who booked. |
| POST | `/bookings` | Student, Admin, Super admin | `bookings.create_booking` | Book one whole court for one slot. Rate limited (10 per minute). |
| POST | `/bookings/{booking_id}/cancel` | Student, Admin, Super admin (own bookings only) | `bookings.cancel_booking` | Cancel the caller's own booking, inside the self-cancel window. A repeat of the caller's own cancel answers the same `200` and writes nothing; one cancelled by staff or a block answers `409 BOOKING_ALREADY_CANCELLED`. Rate limited (10 per minute). |

`GET /slots/summary?date=` (`slots.read_slot_summary`, added 22 Dec 2026 to cut requests): any
signed-in user (`401` otherwise). The free count of every active sport for one day, for the Book
page's sport tiles, in one request instead of one `GET /slots` per sport. `400 INVALID_WINDOW` for a
day outside the booking window, `422` for a bad date; `Cache-Control: no-store`. Returns
`SlotSummaryOut` `{date, server_time, sports: [{sport_id, free_slots}]}` (`app/schemas/booking.py`);
`free_slots` counts the cells `GET /slots` would show the same caller as bookable (`open`, `last` or
`limit`). Built by `get_slot_summary` in `app/services/slot_grid.py` with **three SQL queries**
whatever the number of sports (active sports with their courts, the day's blocks, the day's confirmed
bookings); a sport with no active court is listed with 0. The client caches it for 60 s and does not
poll it. Tests: `tests/integration/test_slot_summary_api.py`, `tests/services/test_slot_summary.py`.

The link-preview card (`GET /invite/card.jpg`, below) draws on JPEG copies of the app's action photos
in `app/assets/invite/photos/` (664 KB on disk), each pre-cropped to the card's 470 × 630 photo
column; a rendered card stays under 300 KB and is cached by the Hosting CDN for a day.

### Staff: home, analytics, bookings

| Method | Path | Permission | Handler | Purpose |
|---|---|---|---|---|
| GET | `/admin/home` | `VIEW_DASHBOARD` | `admin_home.read_staff_home` | Staff Home cards: IDs waiting, starting soon, upcoming blocks, today's numbers. Cards the caller may not see are `null`. |
| GET | `/admin/analytics` | `VIEW_DASHBOARD` | `admin_analytics.read_analytics` | Monthly counts, totals, court utilisation, busiest hours and weekdays for a date range (at most 366 days). |
| GET | `/admin/bookings/today` | `VIEW_BOOKINGS` | `admin_bookings.read_today_board` | Every court and slot of one date with its players. |
| GET | `/admin/bookings/roster` | `VIEW_BOOKINGS` | `admin_bookings.read_roster` | Who holds one court's slot. |
| POST | `/admin/bookings/{booking_id}/override` | `MANAGE_BOOKINGS` | `admin_bookings.override_booking_route` | Staff cancel of one booking, with a reason; emails the student. Rate limited per staff user and per booking. |
| POST | `/admin/bookings/manual` | `MANAGE_BOOKINGS` | `admin_bookings.create_manual_booking` | Staff book a court for an approved student. Rate limited per staff user. |
| GET | `/admin/bookings/history` | `VIEW_HISTORY` | `admin_bookings.read_booking_history` | Booking history with filters. `format=json` is paged; `csv` and `xlsx` download every matching row and write a `history.exported` log line. |

### Staff: ID checks and staff list

| Method | Path | Permission | Handler | Purpose |
|---|---|---|---|---|
| GET | `/admin/users` | `REVIEW_IDS` | `admin_users.list_students` | Students by status, with the waiting-queue numbers. |
| GET | `/admin/users/{user_id}` | `REVIEW_IDS` | `admin_users.get_student` | One student's record. `404` for staff and unknown ids. |
| PATCH | `/admin/users/{user_id}/status` | `REVIEW_IDS` | `admin_users.change_student_status` | Approve, reject or revoke a student. Approval and rejection name the photos the reviewer saw. |
| PATCH | `/admin/users/{user_id}/verification` | `REVIEW_IDS` | `admin_users.update_verification` | Set or move `verified_until`. |
| POST | `/admin/users/bulk-approve` | `REVIEW_IDS` | `admin_users.bulk_approve` | Approve several waiting students; each one that fails a check is skipped and reported. |
| GET | `/admin/users/{user_id}/id-card/{side}` | `REVIEW_IDS` | `admin_id_photos.get_id_card_photo` | Stream one stored photo (`front` or `back`). The view is logged. Every miss is `404`. |
| DELETE | `/admin/users/{user_id}/id-card` | `DELETE_ID_PHOTOS` (Admins and Super admins) | `admin_id_photos.delete_id_card_photos` | Permanently delete a student's photos, cancel their future bookings and email them. |
| GET | `/admin/staff` | `MANAGE_STAFF` | `admin_staff.list_staff` | Every staff member, Super admins first, each with `upcoming_bookings_count` (what a removal would cancel; `bookings.count_confirmed_ending_after_by_user`). |
| POST | `/admin/staff` | `MANAGE_STAFF` | `admin_staff.add_staff` | Pre-create a staff row by Ahmedabad University email (`@ahduni.edu.in`, no `+` part), or promote an existing student. |
| PATCH | `/admin/staff/{user_id}` | `MANAGE_STAFF` | `admin_staff.change_staff_role` | Change a staff role. Refuses to demote the last signed-in Super admin. |
| DELETE | `/admin/staff/{user_id}` | `MANAGE_STAFF` | `admin_staff.remove_staff` | Delete an unused pre-created row, or turn a used account back into a pending student. |

### Staff: blocks, logs, email

| Method | Path | Permission | Handler | Purpose |
|---|---|---|---|---|
| GET | `/admin/blocks` | `BLOCK_COURTS` | `admin_blocks.list_blocks` | Blocks that end on or after a date (default today), at most 2000. |
| POST | `/admin/blocks/preview` | `BLOCK_COURTS` | `admin_blocks.preview_blocks` | Read-only: bookings a block would cancel and clashes with existing blocks. |
| POST | `/admin/blocks` | `BLOCK_COURTS` | `admin_blocks.create_blocks` | Create blocks (dates or weekly recurrence). Cancels every overlapping booking and queues one email per student, in one transaction. |
| PATCH | `/admin/blocks/{block_id}` | `BLOCK_COURTS` | `admin_blocks.update_block` | Change times and reason of one row or a series (`scope`). Only `confirm=true` writes; otherwise it returns the preview. |
| DELETE | `/admin/blocks/{block_id}` | `BLOCK_COURTS` | `admin_blocks.delete_block` | Delete one row or the rest of a series. Bookings it cancelled stay cancelled. |
| GET | `/admin/audit-logs` | `VIEW_AUDIT_LOG` | `admin_audit_logs.list_audit_logs` | Activity log, newest first, with one plain sentence per row. `format=json` is paged; `csv` and `xlsx` download every matching row (at most 100,000) and write an `activity.exported` log line. |
| GET | `/admin/email-outbox/summary` | `VIEW_AUDIT_LOG` | `admin_email_outbox.email_outbox_summary` | Queue numbers and the latest run of each daily job. |
| GET | `/admin/email-outbox` | `VIEW_AUDIT_LOG` | `admin_email_outbox.list_email_outbox` | Emails by status, template and date. Never returns the payload. |
| POST | `/admin/email-outbox/{email_id}/retry` | `MANAGE_SETUP` | `admin_email_outbox.retry_email` | Put a `FAILED` email back to `PENDING`, due now. |

### Super admin only (`MANAGE_SETUP`)

| Method | Path | Handler | Purpose |
|---|---|---|---|
| GET | `/admin/settings` | `admin_settings.read_settings` | Read every booking rule. |
| PATCH | `/admin/settings` | `admin_settings.update_settings` | Change booking rules. Applies from the next request. Returns warnings, for example that existing bookings keep their times. With a `based_on_updated_at` that is not the stored `updated_at`, a change is `409 SETTINGS_CHANGED` (two Super admins, 22 Dec 2026; `settings_rules.parse_based_on`). |
| GET | `/admin/sports` | `admin_sports.list_sports` | Every sport, open or closed, with open court count and upcoming bookings. |
| POST | `/admin/sports` | `admin_sports.create_sport` | Add a sport with 1 to 20 whole courts. Name is unique ignoring case. |
| PATCH | `/admin/sports/{sport_id}` | `admin_sports.update_sport` | Rename, set the number of courts, close or reopen. `preview=true` shows what would be cancelled and saves nothing. |
| GET | `/admin/terms` | `admin_terms.read_admin_terms` | The current rules and regulations, who published them and when. |
| POST | `/admin/terms` | `admin_terms.publish_admin_terms` | Publish a new version. The body is the full list of editable rules and the version it was based on (`409 TERMS_VERSION_CHANGED` if it is stale). |
| GET | `/admin/privacy` | `admin_privacy.read_admin_privacy` | The privacy notice shown now, its version, who published it and when. Version `built-in` with `body: null` before the first publication. Admins get `403`. |
| POST | `/admin/privacy` | `admin_privacy.publish_admin_privacy` | Publish the whole notice as a new version (`201`). Text identical to the current notice publishes nothing and writes no audit row (`200`). The body is the text and the version the editor was opened on (`409 PRIVACY_VERSION_CHANGED` if someone published since). Since 22 Dec 2026 a new notice asks everyone (students and staff who book) to agree again on `/terms`, like new terms; the no-op asks nobody. |

### Machine route

| Method | Path | Who | Handler | Purpose |
|---|---|---|---|---|
| POST | `/internal/tick` | Cloud Scheduler's service account (Google-signed bearer token). No cookie, origin or CSRF. | `internal.tick` | Run the daily jobs that are due, then send due emails for up to 40 seconds. Answers `{jobs_run, emails_processed, email_paused, busy}`. Exists only when `TICK_AUDIENCE` and `TICK_CALLER_EMAIL` are set. Not in the OpenAPI schema. `401` without a bearer token, `403` for any other caller, `503` when Google's certificates cannot be fetched. |

### Link previews (outside `/api/v1`)

`app/api/invite.py`. Firebase Hosting and nginx send `/invite` to the API instead of the single-page app, so a shared link reads as the app's own address. Both routes are public (link crawlers have no cookie), answer `HEAD` too, are not in the OpenAPI schema, and never fail on what the link says: a link that names no real slot gets the generic preview. Both count against the `invite_preview` rate limit; past it they answer the generic preview with `Cache-Control: no-store`, not `429`.

| Method | Path | Who | Handler | Purpose |
|---|---|---|---|---|
| GET, HEAD | `/invite` | Anyone | `invite.invite_page` | Preview page for `?venue=&start=`: `og:` tags for chat apps and a meta refresh to `/book` for people. Shows only what the link says (sport, court, place, time), never who booked. Cached for an hour. |
| GET, HEAD | `/invite/card.jpg` | Anyone | `invite.invite_card` | The 1200 x 630 JPEG preview picture of that slot, or the generic one. Drawn in a worker thread. Cached for a day. |

## Roles and permissions

Roles (`models.enums.Role`): `student`, `admin`, `super_admin`. A user's role is read from the database on every request, so a change applies at once.

`auth.permissions.ROLE_PERMISSIONS` is the only place that turns roles into permissions. A test checks it against `docs/03-architecture/role-permissions.json`.

| Permission | Student | Admin | Super admin | Used by |
|---|---|---|---|---|
| `VIEW_DASHBOARD` | no | yes | yes | `/admin/home`, `/admin/analytics` |
| `VIEW_BOOKINGS` | no | yes | yes | `/admin/bookings/today`, `/admin/bookings/roster` |
| `MANAGE_BOOKINGS` | no | yes | yes | override, manual booking |
| `REVIEW_IDS` | no | yes | yes | `/admin/users` (list, one, status, verification, bulk approve), ID photo stream |
| `DELETE_ID_PHOTOS` | no | yes | yes | delete ID photos |
| `BLOCK_COURTS` | no | yes | yes | `/admin/blocks` |
| `MANAGE_STAFF` | no | yes | yes | `/admin/staff` |
| `VIEW_HISTORY` | no | yes | yes | `/admin/bookings/history` |
| `VIEW_AUDIT_LOG` | no | yes | yes | `/admin/audit-logs`, email outbox summary and list |
| `MANAGE_SETUP` | no | no | yes | booking rules, rules and regulations, privacy notice, sports and courts, retry a failed email |

One rule a permission cannot express lives in `services.staff`: an Admin may only add, change or remove Admins.

A student on a staff route gets `403 FORBIDDEN`. A staff member without the permission, or staff on a student-only route, gets `403 FORBIDDEN_ROLE`. Staff book courts for themselves only with an `@ahduni.edu.in` account (`auth.accounts.may_book_as_staff`). A Super admin signed in with a listed personal account cannot book (ADR-017).

## Rate limits

Defined in `core.rate_limit.LIMITS`. Fixed windows counted in the `rate_limit_counters` table, so all Uvicorn workers share the counts. A refused request still counts. Switch off with `RATE_LIMIT_ENABLED=false` (load tests on a test stack only; production refuses to start with it). A counter that cannot be written fails the request with `500`.

| Name | Limit | Key | Where it applies |
|---|---|---|---|
| `auth_google_ip` | 300 per 5 minutes | Client IP | Counts only refused sign-ins, in `POST /auth/google`. |
| `auth_google_email` | 10 per 10 minutes | SHA-256 of the verified email | `POST /auth/google`, once the token is verified. |
| `onboarding_upload` | 10 per hour | User id | `POST /me/onboarding` |
| `terms_accept` | 10 per hour | User id | `POST /me/terms` |
| `booking_create` | 10 per minute | User id | `POST /bookings` |
| `booking_cancel` | 10 per minute | User id | `POST /bookings/{id}/cancel` |
| `staff_override` | 60 per minute | User id | `POST /admin/bookings/{id}/override` |
| `staff_override_booking` | 10 per minute | Booking id | `POST /admin/bookings/{id}/override` |
| `staff_manual_booking` | 60 per minute | User id | `POST /admin/bookings/manual` |
| `invite_preview` | 120 per minute | Client IP | `GET /invite` and `GET /invite/card.jpg`. Past the limit they answer the generic preview, not `429`. |

The client IP is the socket peer when `TRUSTED_PROXY_HOPS` is `0`. When it is `n` above zero (`core.client_ip.trusted_client_ip`): with exactly `n` `X-Forwarded-For` entries (a request through Firebase Hosting, which replaces the browser's header, plus Cloud Run's own entry) the left-most; with any other count (a direct call to `run.app`) the right-most, which Cloud Run's front end wrote; an entry that is not a plain IP (or an IPv6 address with a scope id) falls back to the right-most, then to the socket peer (LP-01, 25 Dec 2026; the reasoning is in the `core/client_ip.py` docstring and security.md "Rate limiting & reverse proxy"). No counter is keyed on Hosting's own address, which many users share. Residual risk: a direct caller who forges exactly one entry looks like Hosting and still picks its key (ADR-013; only Cloud Armor or an external load balancer closes it). The access log's `client_ip` is the same address, with `edge_ip` (the right-most entry, logged only) next to it when it differs.

## Error codes

Every error body is `{"error_code", "message"}`, plus `details` or `request_id` where relevant. The code, status and message text are in `core.errors` (`ErrorCode`, `ERROR_STATUS`). The meaning of each code is in [error-handling.md](../../docs/04-engineering/error-handling.md). A unit test keeps that list and the enum equal.

| Code | HTTP status | Raised in |
|---|---|---|
| `UNAUTHENTICATED` | 401 | `api.v1.auth`, `api.v1.internal`, `api.v1.me`, `auth.dependencies`, `services.auth`, `services.bookings` (+1 more) |
| `DOMAIN_RESTRICTED` | 403 | `api.v1.auth`, `services.auth`, `services.staff` |
| `ACCOUNT_UNVERIFIED` | 403 | `services.manual_booking`, `services.verification` |
| `TERMS_NOT_ACCEPTED` | 403 | `services.bookings`, `services.onboarding` |
| `CSRF_FAILED` | 403 | `api.v1.auth`, `middleware.csrf` |
| `FEATURE_DISABLED` | 403 | `services.bookings` |
| `FORBIDDEN` | 403 | `api.v1.internal`, `auth.permissions`, `services.staff` |
| `FORBIDDEN_ROLE` | 403 | `auth.permissions`, `services.onboarding`, `services.staff`, `services.verification` |
| `NOT_FOUND` | 404 | `api.v1.admin_id_photos`, `services.admin_users`, `services.blocks`, `services.booking_overrides`, `services.bookings`, `services.email_outbox_admin` (+7 more) |
| `INVALID_WINDOW` | 400 | `services.bookings`, `services.my_bookings`, `services.slot_grid` |
| `CANCELLATION_WINDOW_CLOSED` | 400 | `services.bookings` |
| `BOOKING_ALREADY_CANCELLED` | 409 | `services.bookings` (a self-cancel of a booking staff or a block cancelled, `CANCELLED_BY_ADMIN`; the caller's own repeat cancel is `200`, 23 Dec 2026) |
| `INVALID_OVERRIDE` | 400 | `services.booking_overrides` |
| `INVALID_SETTINGS` | 400 | `services.settings_rules` |
| `INVALID_ONBOARDING` | 400 | `api.v1.me`, `services.admin_users`, `services.onboarding` |
| `VERIFICATION_EXPIRY_REQUIRED` | 400 | `services.verification` |
| `INVALID_BLOCK_RANGE` | 400 | `services.blocks` |
| `INVALID_ID_CARD_FILE` | 400 | `api.v1.me`, `middleware.body_size`, `services.id_card_images` |
| `QUOTA_EXCEEDED` | 409 | `services.bookings` |
| `ALREADY_BOOKED_THIS_SLOT` | 409 | `db.errors`, `services.bookings` |
| `SLOT_FULL` | 409 | `db.errors`, `services.bookings` |
| `SLOT_UNAVAILABLE` | 409 | `db.errors`, `services.blocks`, `services.bookings` |
| `SPORT_INACTIVE` | 409 | nothing returns it today (kept in the enum; see error-handling.md) |
| `DUPLICATE_RESOURCE` | 409 | `db.errors`, `services.sports_admin` |
| `ALREADY_STAFF` | 409 | `services.staff` |
| `LAST_SUPER_ADMIN` | 409 | `services.staff` |
| `INVALID_STATUS_TRANSITION` | 409 | `services.admin_users`, `services.verification` |
| `ID_PHOTOS_CHANGED` | 409 | `services.admin_users` |
| `TERMS_VERSION_CHANGED` | 409 | `services.admin_terms` |
| `PRIVACY_VERSION_CHANGED` | 409 | `services.admin_privacy` |
| `SETTINGS_CHANGED` | 409 | `services.admin_settings` (a Booking rules save whose `based_on_updated_at` is not the stored `updated_at`, 22 Dec 2026) |
| `RATE_LIMITED` | 429 | `api.v1.auth`, `core.rate_limit` |
| `METHOD_NOT_ALLOWED` | 405 | the exception handlers in `core.errors` (framework errors) |
| `VALIDATION_ERROR` | 422 | `api.v1.admin_blocks`, `api.v1.admin_sports`, `middleware.body_size`, `services.activity_log`, `services.admin_users`, `services.analytics` (+3 more) |
| `SERVICE_UNAVAILABLE` | 503 | `api.v1.auth`, `api.v1.health`, `api.v1.internal`, `api.v1.me` (every upload slot taken, `POST /me/onboarding`), `db.errors`, `services.auth`, `services.id_card_images` (the ID photo decode slot stayed busy, `POST /me/onboarding`) |
| `SERVER_ERROR` | 500 | the exception handlers in `core.errors` (framework errors) |

## Database

PostgreSQL 16. Tables are created by Alembic migrations only (`backend/alembic/versions/0001_baseline.py` to `0028_users_privacy_acceptance.py`). Models are in `app/models/`. Enum-like columns are `VARCHAR` with a named `CHECK`, not native enums. Times are stored as timestamps with time zone (UTC in the database) and shown in IST (Asia/Kolkata).

The app connects as a least-privilege role. The owner role (`MIGRATION_DATABASE_URL`) runs migrations and the seed only. Migration `0021` leaves the app role able to read and insert in `audit_logs` but not change or delete rows there.

| Table | Model | What it holds |
|---|---|---|
| `users` | `models.user.User` | Students and staff in one table. Lowercase email (unique), name, `role`, `verification_status` (`PENDING`, `APPROVED`, `REVOKED`, `EXPIRED`), `verified_until`, the two ID photo paths with upload time and consent time, the accepted terms version and time, the agreed privacy notice version and time (`privacy_version`, `privacy_accepted_at`, migration `0028`; set together with the terms by `POST /me/terms`), rejection details, `allow_reupload`, `expiry_reminder_sent_at`, `last_sign_in_at`. A deleted person keeps a row with a tombstone email (`deleted-<id>@deleted.invalid`). |
| `programs` | `models.program.Program` | Academic programme names. Not used since 14 Dec 2026; the table is kept and old audit rows may point at it. |
| `sports` | `models.sport.Sport` | A sport: unique name, optional `daily_quota_override` and `slot_duration_override`, `is_active`. |
| `venues` | `models.sport.Venue` | A court. Belongs to a sport, `capacity` (1 for every real court), `is_active`. Name is unique within the sport. |
| `bookings` | `models.booking.Booking` | One booking of a spot on a court: `user_id`, `venue_id`, `sport_id`, IST `booking_date`, `start_time`, `end_time`, `spot_no`, `status` (`CONFIRMED`, `CANCELLED_BY_USER`, `CANCELLED_BY_ADMIN`), `cancellation_reason`, `cancelled_by_block_id`, `cancelled_at` (migration `0026`: set by every cancel path; `NULL` on rows cancelled before it, and a `CHECK` keeps it off `CONFIRMED` rows). Two partial unique indexes on `CONFIRMED` rows stop a double booking by one student (`uq_bookings_venue_start_user`) and a full slot (`uq_bookings_venue_start_spot`). |
| `admin_blocks` | `models.admin_block.AdminBlock` | A court closed for a time range on one IST date. A block on three courts is three rows; a repeating block shares a `recurrence_group_id`. An exclusion constraint (`ex_admin_blocks_no_overlap`) stops two blocks overlapping on one court. Reason is at most 120 characters. |
| `system_settings` | `models.system_settings.SystemSettings` | One row (`id = 1`) with every booking rule. See [Booking rules](#booking-rules-in-the-database). |
| `email_outbox` | `models.email_outbox.EmailOutbox` | Emails queued in the same transaction as the change that causes them. `template`, JSON `payload`, `status` (`PENDING`, `SENT`, `FAILED`), `attempts`, `next_attempt_at`, `last_error`, `sent_at`. Recipient is stored lowercase. |
| `audit_logs` | `models.audit_log.AuditLog` | Append-only record of staff actions: `actor_id`, `actor_role`, `action_type`, `target_type`, `target_id`, JSON `details` with before and after values. A system action has no actor. |
| `job_runs` | `models.job_run.JobRun` | One row per daily job and IST day. Status (`RUNNING`, `SUCCEEDED`, `FAILED`), attempts, start and finish times, JSON stats, last error. Unique on job name and date: this is what makes a job run once a day. |
| `terms_versions` | `models.terms_version.TermsVersion` | Published versions of the rules and regulations: version string, JSON list of rules, who published and when. The highest `id` is current. Before the first publication the text built into `services.terms` is current. |
| `privacy_versions` | `models.privacy_version.PrivacyVersion` | Published versions of the privacy notice (migration `0027`): unique version string (the IST date, or `<date>.2`, `<date>.3` for later ones that day), plain-text `body` (a `CHECK` refuses an empty one), who published (`SET NULL` if that account is removed) and when. The highest `id` is current. The app never changes or deletes a row. The migration adds no row: until the first publication the frontend shows its built-in notice (`features/privacy/defaultNotice.ts`). |
| `rate_limit_counters` | `models.rate_limit_counter.RateLimitCounter` | Fixed-window counters, primary key (`key`, `window_start`). `UNLOGGED`: a crash empties it, which only resets the counts. |
| `alembic_version` | (Alembic) | The current migration id. Migration `0011` made it read-only for the app role. |

Full column lists, constraints and indexes are in [database.md](../../docs/03-architecture/database.md).

### Booking rules in the database

The single `system_settings` row. Defaults are in `core.settings_defaults`; the allowed ranges are in `services.settings_rules`. Super admins change them on the Booking rules page; changes apply from the next request.

| Column | Default | Allowed values | Meaning |
|---|---|---|---|
| `opening_time` | 08:00 | before `closing_time` | First slot start, IST. |
| `closing_time` | 21:00 | after `opening_time` | Last slot end, IST. |
| `slot_duration_mins` | 60 | 15 to 240, steps of 5 | Slot length. A sport's `slot_duration_override` wins. |
| `block_granularity_mins` | 15 | 5, 10, 15, 20, 30 or 60 | Step for block start and end times. |
| `max_block_series_days` | 183 | 1 to 366 | Longest recurring block series: the last day is at most this many days after the first (183 gives 184 dates). |
| `quota_scope` | `per_sport` | `per_sport`, `per_court` | Whether the daily quota counts per sport or per court. |
| `default_daily_quota` | 1 | 1 to 20 | Bookings per student per day. A sport's `daily_quota_override` wins. |
| `max_courts_per_day` | none (unlimited) | 1 to 20 or none | Most distinct courts one student may book in a day. |
| `walk_in_cutoff_mins` | 15 | 0 to 120 | A slot that has started can still be booked until this many minutes remain. |
| `enable_self_cancellation` | true | true, false | Whether students may cancel their own bookings. |
| `self_cancel_cutoff_mins` | 30 | 0 to 1440 | Latest a student may cancel, in minutes before the start. 0 means any time before the start. |
| `advance_booking_days` | 0 | 0 to 30 | How many days ahead a booking may be made. 0 is same day only. |
| `verification_validity_months` | 6 | 1 to 60 | Months from approval to `verified_until`. |
| `expiry_reminder_days` | 30 | 1 to 180 | How many days before `verified_until` the reminder email is queued. |

## Settings (environment variables)

All variables are read by `core.config.AppConfig` (pydantic-settings). Real environment variables win over `backend/.env`, which wins over the repo-root `.env`. The app refuses to start if a value is invalid, and the error names the variable, never its value. The startup log line (`AppConfig.safe_summary`) leaves out secrets.

"Required in production" means the app refuses to start in production without it, or it is needed for a part of the system to work.

| Name | Default | Required in production? | What it does |
|---|---|---|---|
| `APP_ENV` | `development` | Set to `production` | `development`, `test` or `production`. `production` turns on the checks in this table and hides the API docs. |
| `LOG_LEVEL` | `INFO` | No | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `DATABASE_URL` | none | Yes, in every environment | `postgresql+asyncpg://` URL of the least-privilege app role. In production it must name an explicit role, and a different one from `MIGRATION_DATABASE_URL` when that is set. |
| `MIGRATION_DATABASE_URL` | none | Only for `alembic` and the seed | Owner-role URL. The API and worker never get it. Alembic refuses to run without it when `APP_ENV=production`. |
| `GOOGLE_CLIENT_ID` | empty | Yes | Google OAuth client id. Must end in `.apps.googleusercontent.com` in production. |
| `AUTH_TEST_MODE` | `false` | Must be `false` | Accepts `test:<email>:<name>` tokens and skips Google's signature check. Refused outside development and test, and never allowed on Cloud Run (`K_SERVICE` set). |
| `JWT_SECRET` | none | Yes | Signs session tokens and CSRF tokens. At least 32 characters outside `test`; placeholder values such as `change_me` are refused in production. |
| `JWT_EXPIRE_MINUTES` | 10080 (7 days) | No | Session lifetime, 5 to 43200. No sliding refresh. |
| `COOKIE_SECURE` | `false` | Must be `true` | Sets `Secure` on the cookies. |
| `CSRF_COOKIE_FORWARDED` | `true` | Must be `false` on Cloud Run | When `false`, the CSRF header token is checked against the session alone, because Firebase Hosting forwards only the `__session` cookie. |
| `TRUSTED_PROXY_HOPS` | 0 (0 to 5) | At least 1 on Cloud Run (2 behind Hosting) | Proxies in front of the API that append to `X-Forwarded-For`. Used for the rate limit's client IP and the access log's `client_ip`. |
| `K_SERVICE` | none | Set by Cloud Run | The Cloud Run service name. Triggers the Cloud Run checks above. Do not set it by hand. |
| `TEST_CLOCK_OFFSET_SECONDS` | 0 | Must be 0 | Moves "now" back by this many seconds, at most a day. Allowed only when `APP_ENV=test` (browser tests). |
| `RATE_LIMIT_ENABLED` | `true` | Must be `true` (start-up refuses `false`) | `false` disables the app rate limits (load tests on a test stack only). |
| `APP_BASE_URL` | `http://localhost:5173` | Yes | Base of links in emails. In production an absolute `https://` URL with a real host. |
| `SUPER_ADMIN_EMAILS` | empty list | Yes, for the first Super admin | Comma-separated. Addresses on this list become `super_admin` at first sign-in. Each must be `@ahduni.edu.in` or on a `SUPER_ADMIN_PERSONAL_DOMAINS` domain. The retention job never deletes these rows. The app warns at start-up if there is no Super admin and this list is empty. |
| `SUPER_ADMIN_PERSONAL_DOMAINS` | `gmail.com` | No | Comma-separated domains where a personal address in `SUPER_ADMIN_EMAILS` may sign in, as Super admin only. Cannot list `ahduni.edu.in`. |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:8080` | Yes | Comma-separated origins. Also the list the CSRF origin check uses. Must be `https` in production. |
| `ID_CARD_STORAGE_DIR` | `/data/id-cards` | Yes (a persistent volume) | Absolute path of the private photo folder. The app and the worker must see the same folder. |
| `SMTP_HOST` | `mailpit` | Yes | Mail server host. |
| `SMTP_PORT` | 1025 | Yes | 1 to 65535. Port 465 needs `SMTP_SECURITY=ssl`; 587 and 25 need `starttls` or `none`. |
| `SMTP_USERNAME` | none | If the server needs login | Must be set together with `SMTP_PASSWORD`. |
| `SMTP_PASSWORD` | none | If the server needs login | For Gmail, an App password. |
| `SMTP_SECURITY` | `none` | Must not be `none` | `starttls`, `ssl` or `none`. Must be `starttls` or `ssl` when `SMTP_USERNAME` is set. |
| `SMTP_FROM` | `Ahmedabad University Sports Booking <noreply@example.com>` | Yes, a real mailbox | Sender. The default is a placeholder that production refuses (example.com, `.test`, `.invalid`, `.localhost`). Exactly one address, optional display name. |
| `SMTP_REPLY_TO` | none | No | Reply-To address. If set, it must not be a placeholder in production. |
| `PRIVACY_CONTACT_EMAIL` | none | Yes | Grievance contact. One plain ASCII address; not a placeholder in production. The deploy passes it to the frontend build as `VITE_PRIVACY_CONTACT_EMAIL`, but since 21 Dec 2026 the privacy page shows the published or built-in notice text, which names its own contacts, and no longer reads it. Whether to drop the setting is undecided. |
| `EMAIL_MAX_PER_MINUTE` | 20 | No | Send limit per minute. |
| `EMAIL_DAILY_LIMIT` | 400 | No | Send limit per rolling 24 hours (a consumer Gmail mailbox allows about 500). |
| `EMAIL_MAX_ATTEMPTS` | 8 | No | Tries before a row becomes `FAILED`. |
| `EMAIL_POLL_INTERVAL_SECONDS` | 5 | No | How often the worker loop looks for due emails. |
| `EMAIL_BATCH_SIZE` | 10 | No | Most emails sent per pass before the budget is read again. |
| `EMAIL_BACKOFF_BASE_SECONDS` | 30 | No | First retry delay; doubles each attempt. |
| `EMAIL_BACKOFF_MAX_SECONDS` | 3600 | No | Longest retry delay. Not less than the base. |
| `EMAIL_QUOTA_PAUSE_SECONDS` | 3600 | No | How long sending pauses when the mailbox reports its quota is used up. |
| `EMAIL_OUTBOX_RETENTION_DAYS` | 90 | No | `SENT` and `FAILED` rows older than this are deleted daily. |
| `TICK_AUDIENCE` | none | Yes on Cloud Run | The `https://` URL Cloud Scheduler calls. Set together with `TICK_CALLER_EMAIL`; without both, the tick route does not exist. |
| `TICK_CALLER_EMAIL` | none | Yes on Cloud Run | The one service account whose Google-signed token may call the tick route. |

Every problem found is reported in one start-up error, so one failed start names all the variables to fix.

Two more places read the environment directly:

- `core.time` reads `APP_ENV` and `TEST_CLOCK_OFFSET_SECONDS` for the test clock.
- `db.migration_url.MigrationEnv` (Alembic and the seed) reads `APP_ENV`, `MIGRATION_DATABASE_URL` and `DATABASE_URL` only. It does not need `JWT_SECRET`. `app.e2e_fixtures` reads `APP_ENV`, `DATABASE_URL` and `ID_CARD_STORAGE_DIR` directly.

## Background work

Two ways to run it, with the same code:

- **Production (Cloud Run):** there is no always-on worker. Cloud Scheduler calls `POST /api/v1/internal/tick`. The API instance that answers runs one pass: `worker.tick.TickRunner.run` runs the daily jobs that are due (`Scheduler.tick`), then sends due emails until nothing is due, the send budget is used, or 40 seconds have passed. One pass at a time per process; an overlapping call returns `busy`. A pause after an SMTP login failure (15 minutes) or a quota error (`EMAIL_QUOTA_PAUSE_SECONDS`) is remembered on the runner, so later calls skip sending. The code assumes a call about once a minute; the schedule itself is set in the deployment, not in this code (`deploy/gcp/deploy.sh` creates the Cloud Scheduler job with the schedule `* * * * *`, once a minute, in `Asia/Kolkata`).
- **Docker Compose, CI, browser tests:** `python -m app.worker` (`worker.runner.main`) runs the email loop and the job scheduler loop together until `SIGTERM` or `SIGINT`. The process has no HTTP port and a connection pool of 4. The scheduler wakes every 30 seconds and touches `/tmp/worker-heartbeat`; `python -m app.worker.healthcheck` exits 1 when that file is missing or older than 120 seconds.

### Daily jobs

Defined in `worker/jobs.py` (`build_jobs`). Times are IST. A job is due when the time has passed and `job_runs` has no `SUCCEEDED` row for that job and date, so a job missed at its time runs as soon as the worker is up. Each job must be safe to run twice and must catch up in one run. A job holds a PostgreSQL advisory lock while it runs. A failed job is retried after 15 minutes, at most 3 attempts a day. `last_error` stores only the exception class.

| Order | Job name | Time | What it does | Code |
|---|---|---|---|---|
| 1 | `expire_verifications` | 00:05 | Marks `APPROVED` students whose `verified_until` has passed as `EXPIRED` and cancels their bookings dated after it. Works in batches of 500. No email. | `worker.expire_verifications`, `services.verification_expiry` |
| 2 | `send_expiry_reminders` | 00:05 | Queues the "access ending" email for students within `expiry_reminder_days` of `verified_until`, once per `verified_until`. | `services.expiry_reminders` |
| 3 | `sweep_orphan_id_cards` | 00:05 | Deletes photo files older than 1 hour that no user row points to. Reports scanned, referenced, deleted, unexpected files and delete errors. | `worker.sweep_orphan_id_cards`, `storage.id_card_sweep` |
| 4 | `purge_old_outbox_rows` | 03:00 | Deletes `SENT` and `FAILED` outbox rows older than `EMAIL_OUTBOX_RETENTION_DAYS`. Never touches `PENDING`. | `worker.jobs` |
| 5 | `purge_expired_personal_data` | 03:15 | Deletes the personal data of students whose access ended more than 6 months ago: photo files, name, email (in `users` and the audit rows), profile fields, and their outbox rows. Batches of 100, one audit row per batch with counts only. Skips emails in `SUPER_ADMIN_EMAILS`. | `services.personal_data_retention` |

To add a job: write `async def my_job(session, today_ist) -> dict` and add one `Job(...)` line to `build_jobs()`.

### Email outbox loop

`worker.outbox.OutboxWorker`. Each pass reads the send budget (the smallest of `EMAIL_BATCH_SIZE`, `EMAIL_MAX_PER_MINUTE` minus sent in the last minute, `EMAIL_DAILY_LIMIT` minus sent in the last 24 hours). It then handles emails one at a time, one transaction each: claim the next due `PENDING` row with `FOR UPDATE SKIP LOCKED`, render it, send it, record the result. A crash after sending can send that one email again, so delivery is at least once.

- Accepted by the server: `SENT`.
- Temporary failure (connection error, timeout, SMTP 4xx, a send over 10 seconds): one more attempt, retry after `min(EMAIL_BACKOFF_MAX_SECONDS, EMAIL_BACKOFF_BASE_SECONDS * 2^(attempts-1))` with random jitter. At `EMAIL_MAX_ATTEMPTS` the row is `FAILED`.
- Permanent failure (SMTP 5xx, unknown template, bad payload, recipient that is not one plain address): `FAILED` at once.
- Quota reached, or login rejected: not counted as an attempt. The row waits and sending pauses.

Four email templates exist (`models.enums.EmailTemplate`): `VERIFICATION_APPROVED`, `VERIFICATION_REVOKED`, `VERIFICATION_EXPIRING`, `BOOKING_CANCELLED_BY_ADMIN`. Producers are in `services.notifications` and `services.expiry_reminders`; renderers are in `services.email.templates`.

## Command-line tools

Run inside the `api` container (`docker compose exec api ...`) or from `backend/` with the right environment.

| Command | What it does |
|---|---|
| `python -m app.cli grant-super-admin <email>` | Break-glass: make an `@ahduni.edu.in` address a Super admin. Writes an audit row with no actor. |
| `python -m app.cli send-test-email <address>` | Send one test email with the current `SMTP_*` settings. Prints no secrets. |
| `python -m app.worker.outbox_cli list [--status S] [--since D] [--show-emails] [--limit N]` | List emails, newest first. Recipients are masked unless `--show-emails`. |
| `python -m app.worker.outbox_cli retry <id>` or `retry --all-failed [--since D]` | Put `FAILED` emails back to `PENDING`. Writes `EMAIL_RETRIED` audit rows. |
| `python -m app.worker.outbox_cli stats` | Queue numbers and the last run of each daily job. |
| `python -m app.seed [--dev]` | Idempotent seed: the settings row, then the real sports and courts if there are no sports. With `--dev` it adds sample data instead of the real sports. Runs as the owner role. |
| `python -m app.services.email.preview` | Write a sample email to look at (see the module for its options). |
| `python -m scripts.idcard_orphans` | Read-only check of the photo folder against the database. Deletes nothing. |
| `python -m scripts.loadtest_seed --confirm-non-production [--cleanup]` | Create (or remove) the data for the load test. Refuses unless every existing student email starts with `loadtest.`. |
| `python -m app.e2e_fixtures reset`, `clock`, `seed-booking`, `seed-failed-email` | Test data for the Playwright suite. Refuses unless `APP_ENV=test`. |
| `python -m app.worker` | The long-running worker (see above). |
| `python -m app.worker.healthcheck` | The worker's Docker health check. |

## Module reference

### `app/api/`
HTTP layer. `api/v1/` has one router module per area of the API; `api/v1/router.py` includes them all. `api/invite.py` has the two link-preview routes outside `/api/v1`. `api/deps.py` has the shared dependencies (`get_app_config`, `get_settings`, `get_now`). `api/audit.py` marks each admin write route with the audit actions it writes and has the check that no admin write route lacks them. Handlers are thin: parse input, call one service, set `Cache-Control`. The handlers are listed in the route table above, not here.


#### `api/audit.py`

Audit metadata for admin routes, and the check that none ships without it (#32).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `audit_actions` | Return the `openapi_extra` value declaring the audit actions a route writes. | - | api.v1.admin_blocks, api.v1.admin_bookings, api.v1.admin_email_outbox, api.v1.admin_id_photos (+6) |
| `operations_missing_audit_actions` | Return `"METHOD /path"` for each admin mutation without a valid action list. | - | - |

#### `api/deps.py`

Shared FastAPI dependencies for API routes.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_app_config` | Return the AppConfig attached to the FastAPI application state. | - | api.v1.admin_email_outbox, api.v1.admin_id_photos, api.v1.admin_staff, api.v1.auth (+3) |
| `get_settings` | Return the `system_settings` row, loaded from the database for this request. | - | api.v1.admin_analytics, api.v1.admin_bookings, api.v1.admin_home, api.v1.me (+3) |
| `get_now` | Return "now" in IST (timezone-aware) for rules that compare against the clock. | - | api.v1.admin_analytics, api.v1.admin_bookings, api.v1.admin_email_outbox, api.v1.admin_home (+7) |

### `app/auth/`
Who the caller is and what they may do. Google token checking (`google.py`), the session JWT and CSRF tokens (`session.py`), which accounts may sign in or keep a session (`accounts.py`), the user dependency (`dependencies.py`), role and permission checks (`permissions.py`), the Cloud Scheduler caller check (`scheduler_caller.py`) and the test-mode sign-in (`test_mode.py`, used only when `AUTH_TEST_MODE` is on). `verified.py` defines `require_verified_student`; no route uses it today (booking checks the same rules after locking the user row).


#### `auth/accounts.py`

Which Google accounts may sign in and keep a session (auth.md, ADR-017).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `is_au_account` | True only for `<local>@ahduni.edu.in` (any case) with `hd` exactly `ahduni.edu.in`. | - | services.auth, services.staff |
| `is_listed_personal_account` | True for a personal account listed in `SUPER_ADMIN_EMAILS`. | - | services.auth |
| `is_au_email` | Whether a stored (lowercase) `users.email` is an `@ahduni.edu.in` address. | - | services.staff |
| `session_account_allowed` | Whether the account behind a session may still use it (`get_current_user`). | - | auth.dependencies |
| `may_book_as_staff` | Staff book courts for themselves only with an `@ahduni.edu.in` account (ADR-017). | - | services.me, services.onboarding, services.verification |

#### `auth/dependencies.py`

FastAPI dependencies that resolve the signed-in user from the session cookie.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SessionEndedError` (class, ApiError) | `401 UNAUTHENTICATED` that also expires the `__session` and `csrf_token` cookies. | - | - |
| `get_current_user` | Return the signed-in `User`, loaded from PostgreSQL on every request. | SessionEndedError | api.v1.admin_blocks, api.v1.admin_email_outbox, api.v1.admin_home, api.v1.admin_privacy (+9) |

#### `auth/google.py`

Google ID token verification for `POST /auth/google` (auth.md steps 1-2; ADR-004).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `InvalidGoogleTokenError` (class, Exception) | The token is not a valid Google ID token for this app. | - | auth.test_mode, services.auth |
| `GoogleUnavailableError` (class, Exception) | The token could not be checked: Google's certificates could not be fetched or read, or `GOOGLE_CLIENT_ID` is not set. | - | services.auth |
| `GoogleIdentity` (class) | The claims of a verified Google ID token that sign-in uses. | - | auth.test_mode, services.auth |
| `identity_from_claims` | Pick the sign-in claims out of a verified token's payload. | InvalidGoogleTokenError | - |
| `GoogleTokenVerifier` (class, Protocol) | Checks a Google ID token; implemented by `GoogleIdTokenVerifier` and test fakes. | - | api.v1.auth, auth.test_mode, main, services.auth |
| `GoogleTokenVerifier.verify()` | Return the token's identity. | - | - |
| `GoogleIdTokenVerifier` (class) | Verify Google ID tokens with `google-auth` against `GOOGLE_CLIENT_ID`. | - | main |
| `GoogleIdTokenVerifier.verify()` | See `GoogleTokenVerifier.verify`. | GoogleUnavailableError | - |
| `GoogleIdTokenVerifier.close()` | Close the pooled HTTP connections (app shutdown). | - | - |
| `get_google_verifier` | FastAPI dependency: the app's `GoogleTokenVerifier` (overridable in tests). | - | api.v1.auth, main |

#### `auth/permissions.py`

The role -> permission map and the RBAC dependencies (permissions.md §4, ADR-009).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Permission` (class, StrEnum) | What an endpoint needs. The lowercase values are the `GET /me` `permissions` items. | - | api.v1.admin_analytics, api.v1.admin_audit_logs, api.v1.admin_blocks, api.v1.admin_bookings (+12) |
| `permissions_for` | The effective permissions of `user`, as sent in `GET /me` `permissions`. | - | api.v1.admin_home, services.me, services.staff_home |
| `PermissionDependency` (class) | The `Depends()` target made by `require_permission`. | FORBIDDEN, FORBIDDEN_ROLE | - |
| `RoleDependency` (class) | The `Depends()` target made by `require_roles`; marker `__required_roles__`. | FORBIDDEN, FORBIDDEN_ROLE | - |
| `require_permission` | A dependency that admits only staff holding **every** permission in `needed`. | ValueError | api.v1.admin_analytics, api.v1.admin_audit_logs, api.v1.admin_blocks, api.v1.admin_bookings (+10) |
| `require_roles` | A dependency that admits only the given roles, for role-only checks such as "students only". | ValueError | api.v1.bookings, api.v1.me, auth.verified |
| `required_permissions` | Every permission a FastAPI `Dependant` requires, from its whole dependency tree. | - | - |
| `unprotected_admin_routes` | `"METHODS path"` for each route that can answer under `/api/v1/admin` unprotected. | - | - |
| `assert_admin_routes_protected` | Raise `RuntimeError` naming every unprotected `/api/v1/admin` route (deny by default). | RuntimeError | main |

#### `auth/scheduler_caller.py`

Who may wake the worker's duties (ADR-016): only Cloud Scheduler's service account.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `InvalidSchedulerTokenError` (class, Exception) | Not a valid token of the scheduler's service account (never carries Google's text). | - | api.v1.internal |
| `SchedulerUnavailableError` (class, Exception) | Google's certificates could not be fetched: a server-side problem; Scheduler retries. | - | api.v1.internal |
| `SchedulerCallerVerifier` (class) | Checks the bearer token of `POST /internal/tick`; see the module docstring. | - | api.v1.internal, main |
| `SchedulerCallerVerifier.verify()` | Return if `token` is the scheduler's; raise `InvalidSchedulerTokenError` if not. | InvalidSchedulerTokenError | - |
| `SchedulerCallerVerifier.close()` | Close the pooled HTTP connections (app shutdown). | - | - |

#### `auth/session.py`

Session JWT and signed double-submit CSRF cookies (docs/03-architecture/auth.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SessionClaims` (class) | The verified claims of a session token. | - | - |
| `create_session_token` | Sign a new session JWT for `user_id`; return `(token, jti)`. | - | - |
| `decode_session_token` | Verify a session JWT and return its claims, or `None` for any invalid token. | - | auth.dependencies, middleware.csrf |
| `new_csrf_token` | Return a new CSRF token `"{nonce}.{sig}"` bound to the session `jti`. | - | - |
| `verify_csrf_token` | True only if `token` was made by `new_csrf_token` for this `jti` and secret. | - | middleware.csrf |
| `issue_session` | Set a new `__session` JWT and a matching `csrf_token` cookie on `response`. | - | api.v1.auth |
| `clear_session` | Expire both cookies (`Max-Age=0`) with the same `Path`, `SameSite` and `Secure`. | - | api.v1.auth, auth.dependencies |
| `ensure_csrf_cookie` | Re-issue `csrf_token` when the request's session is valid but its token is not. | - | api.v1.me |

#### `auth/test_mode.py`

`AUTH_TEST_MODE` sign-in (#83): `id_token = "test:<email>:<Full Name>"` skips Google's check.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TestModeVerifier` (class) | Reads `test:<email>:<Full Name>` tokens; hands anything else to `fallback`. | - | main |
| `TestModeVerifier.verify()` | See `GoogleTokenVerifier.verify`. | InvalidGoogleTokenError | - |

#### `auth/verified.py`

`require_verified_student`: the route guard for endpoints only an approved student may use.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `require_verified_student` | Resolve to the signed-in student, or refuse. | - | services.verification |

### `app/core/`
Shared building blocks with no business rules: settings (`config.py`), error codes and the error envelope (`errors.py`), JSON logging with secret redaction (`logging.py`), the PostgreSQL-backed rate limits (`rate_limit.py`) and the client address they trust (`client_ip.py`), the request id (`request_id.py`), the documented defaults of the booking rules (`settings_defaults.py`) and IST/UTC time helpers (`time.py`).


#### `core/client_ip.py`

Which `X-Forwarded-For` address the per-IP rate limits and the access log trust (LP-01, LP-02; the reasoning is in the module docstring).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `forwarded_entries` | Every `X-Forwarded-For` entry, left to right, across header lines. | - | core.logging, core.rate_limit |
| `trusted_client_ip` | The client address: the peer with no trusted proxies; the left-most of exactly `hops` entries; else the right-most. | - | core.logging, core.rate_limit |
| `edge_ip` | The right-most entry as a plain IP (what the nearest trusted proxy saw), or `None`. Logged as `edge_ip`, never a rate-limit key. | - | core.client_ip, core.logging |

#### `core/config.py`

Typed application configuration loaded from environment variables.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AppConfig` (class, BaseSettings) | Typed, fail-fast application configuration loaded from environment variables. | - | api.deps, api.v1.admin_email_outbox, api.v1.admin_id_photos, api.v1.admin_staff (+11) |
| `get_config` | Return a cached AppConfig instance. | - | cli, main, services.email.layout, worker.jobs (+3) |

#### `core/errors.py`

Standardized API error codes, ApiError exception, and FastAPI exception handlers.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `ErrorCode` (class, StrEnum) | Canonical API error codes; the set equals the list in error-handling.md. | - | api.v1.admin_blocks, api.v1.admin_id_photos, api.v1.admin_sports, api.v1.auth (+32) |
| `ApiError` (class, Exception) | Domain error translated directly into the standard JSON error envelope. | - | api.v1.admin_blocks, api.v1.admin_id_photos, api.v1.admin_sports, api.v1.internal (+31) |
| `current_request_id` | Return the active request ID from ContextVar or request.state, generating one if absent. | - | api.v1.health |
| `build_error_payload` | Build a JSON body conforming to docs/04-engineering/error-handling.md. | - | api.v1.health |
| `api_error_response` | Render `exc` as the standard `{ "error_code", "message" }` JSON envelope. | - | middleware.body_size, middleware.csrf |
| `UnhandledExceptionMiddleware` (class) | Catch unhandled HTTP exceptions inside Starlette's ServerErrorMiddleware. | - | main |
| `handle_api_error` | Build the standard error envelope for `exc` (for handlers registered elsewhere). | - | db.errors |
| `unexpected_error_response` | Log `exc` at ERROR and build the generic `500 SERVER_ERROR` envelope. | - | db.errors |
| `register_exception_handlers` | Attach standardized JSON error handlers to the FastAPI application. | - | main |

#### `core/logging.py`

Structured IST JSON logging, PII/secret redaction, and pure ASGI access-log middleware.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `mark_exception_logged` | Remember that `exc` was already logged with `request_id` in the current asyncio task. | - | core.errors |
| `RedactionFilter` (class, logging.Filter) | Mask sensitive extra keys and JWT-like tokens before formatting. | - | - |
| `JsonFormatter` (class, logging.Formatter) | Emit one JSON object per line with IST timestamps and request_id correlation. | - | - |
| `JsonFormatter.formatException()` | Format a logged exception; if a database or validation error is in its chain or in any member of an exception group (Python prints those too), drop every message. | - | - |
| `configure_logging` | Configure root, uvicorn, and uvicorn.error loggers for one-line IST JSON on stdout. | - | main, seed.cli, worker.runner |
| `AccessLogMiddleware` (class) | Pure ASGI middleware logging one structured JSON line per HTTP request (no PII). Its `client_ip` is the address the rate limiter keys on (`trusted_proxy_hops`); on Cloud Run a direct caller who forges exactly one `X-Forwarded-For` entry can still pick it (security.md, residual risk), so `edge_ip`, the address Cloud Run saw, is added when it differs. | - | core.errors, main |

#### `core/rate_limit.py`

App-level rate limits (security.md "Rate limiting", #30), counted in PostgreSQL.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Limit` (class) | `max_requests` per fixed window of `window_seconds`, counted per `scope`. | - | - |
| `RateLimitedError` (class, ApiError) | `429 RATE_LIMITED` with `Retry-After` (seconds to the end of the window). | - | - |
| `email_key` | The counter key for an email: its SHA-256, never the address. | - | api.v1.auth |
| `client_ip` | The client address used as a rate-limit key (`core.client_ip.trusted_client_ip`). | - | api.invite, api.v1.auth |
| `enforce` | Count one hit on limit `name` for `key`; raise `RateLimitedError` past the limit. | RateLimitedError | api.invite, api.v1.auth |
| `rate_limit` | Dependency factory for the named limit: per IP, per signed-in user or per booking id. | ValueError | api.v1.admin_bookings, api.v1.auth, api.v1.bookings, api.v1.me |
| `limits_of` | The names of every limit in a FastAPI `Dependant`'s dependency tree. | - | - |

#### `core/request_id.py`

Pure ASGI request ID middleware and ContextVar accessor.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_request_id` | Return the current request ID from context, or None outside a request. | - | core.errors, core.logging, services.audit |
| `resolve_request_id` | Reuse a validated incoming X-Request-ID or generate a fresh UUID4 hex ID. | - | - |
| `RequestIdMiddleware` (class) | Pure ASGI middleware that assigns, propagates, and echoes X-Request-ID. | - | core.errors, main |

#### `core/settings_defaults.py`

Documented default of every `system_settings` value (database.md, business-rules.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `settings_defaults` | Return a new, independent copy of `SETTINGS_DEFAULTS` that the caller may change. | - | services.settings_rules |

#### `core/time.py`

Timezone-aware IST (Asia/Kolkata) and UTC time helpers.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `e2e_clock_offset` | The E2E clock offset: zero unless `APP_ENV=test` and a valid backward offset is set. | - | - |
| `now_utc` | Return the current timezone-aware UTC datetime. | - | auth.session, core.rate_limit, db.base, e2e_fixtures (+15) |
| `now_ist` | Return the current timezone-aware IST datetime. | - | api.deps, e2e_fixtures, seed.cli, services.blocks (+2) |
| `today_ist` | Return today's calendar date in IST. | - | services.admin_privacy, services.admin_terms, services.admin_users, services.bookings (+7) |
| `to_ist` | Convert an aware datetime to IST; reject naive datetimes. | ValueError | db.jsonb, schemas.dates, seed.dev, seed.slots (+21) |

### `app/db/`
Database plumbing. Engine and per-request session (`session.py`), the declarative base and column mixins (`base.py`), mapping of database errors to API errors (`errors.py`, `error_info.py`), JSON conversion for JSONB columns (`jsonb.py`) and the URL Alembic and the seed use (`migration_url.py`).


#### `db/base.py`

Declarative base, naming convention and shared column mixins for every ORM model.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Base` (class, DeclarativeBase) | Declarative base shared by every model; `Base.metadata` is Alembic's target. | - | models.admin_block, models.audit_log, models.booking, models.email_outbox (+8) |
| `UUIDPrimaryKey` (class) | `id UUID PRIMARY KEY`. | - | models.admin_block, models.audit_log, models.booking, models.email_outbox (+1) |
| `CreatedAt` (class) | `created_at TIMESTAMPTZ NOT NULL`. | - | models.admin_block, models.audit_log, models.booking, models.email_outbox (+1) |
| `enum_column` | `VARCHAR(length)` column type that stores `enum_cls` values and adds no CHECK itself. | - | models.booking, models.email_outbox, models.enums, models.job_run (+2) |

#### `db/error_info.py`

Read the SQLSTATE and constraint name of a database error raised through SQLAlchemy/asyncpg.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `constraint_name` | Return the name of the constraint an `IntegrityError` violated, if PostgreSQL reported one. | - | core.logging, db.errors |
| `sqlstate` | Return the PostgreSQL SQLSTATE of a database error (e.g. | - | core.logging, db.errors |

#### `db/errors.py`

Helpers for reading database errors raised through SQLAlchemy and asyncpg.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `map_integrity_error` | Return the documented `ApiError` for `exc`, or `None` when it has no API meaning. | - | repositories.bookings, services.admin_users, services.blocks, services.bookings (+3) |
| `handle_integrity_error` | App-wide handler: no database error text ever reaches a client. | - | - |
| `handle_pool_timeout` | App-wide handler: no pooled connection came free in time, so `503` with `Retry-After` (logged at `WARNING`, no traceback). | SERVICE_UNAVAILABLE | - |
| `register_database_error_handlers` | Attach `handle_integrity_error` and `handle_pool_timeout` to the application (called from `create_app()`). | - | main |

#### `db/jsonb.py`

Convert Python values to plain JSON for `JSONB` columns (`audit_logs.details`, `email_outbox.payload`).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `to_jsonb` | Return `value` as plain JSON types, recursing into mappings and sequences. | TypeError, ValueError | services.audit |
| `to_jsonb_object` | Return `mapping` as a JSON object; keys must be strings (or string enum members). | TypeError | repositories.audit_logs, repositories.email_outbox, worker.scheduler |

#### `db/migration_url.py`

Which database URL Alembic and the seed connect with (#11, #20).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `MigrationEnv` (class, BaseSettings) | The variables Alembic and the seed read; real environment variables win over the files. | - | seed.cli |
| `normalize_async_url` | Use the asyncpg driver for plain `postgres://` and `postgresql://` URLs. | - | e2e_fixtures |
| `migration_database_url` | Return the owner-role URL; only outside production fall back to `DATABASE_URL`. | RuntimeError | e2e_fixtures, seed.cli |

#### `db/session.py`

Async SQLAlchemy engine, session factory, and FastAPI session dependency.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `create_engine` | Create the async SQLAlchemy engine; asyncpg connections open with `jit = off`. | - | cli, main, worker.outbox_cli, worker.runner |
| `create_session_factory` | Create an async session factory bound to the given engine. | - | cli, main, worker.outbox_cli, worker.runner (+2) |
| `get_session` | Yield an AsyncSession per request; roll back uncommitted work on exit. | RuntimeError | api.deps, api.v1.bookings, api.v1.me_bookings, api.v1.slots (+1) |

### `app/middleware/`
Pure ASGI middleware for this API: request body size caps (`body_size.py`), CSRF protection (`csrf.py`) and security headers (`security_headers.py`). Request ids and access logs are in `core`.


#### `middleware/body_size.py`

Pure ASGI middleware that caps request bodies (#296).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `BodySizeLimitMiddleware` (class) | Refuse a request body over its cap with `413`, before or while the route reads it. | - | main |

#### `middleware/csrf.py`

Pure ASGI CSRF protection: `Origin` check and signed double-submit token on mutations.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `CsrfFailure` (class, StrEnum) | Why a mutation was refused; logged as `reason` (never a token or cookie value). | - | - |
| `loggable_origin` | Return `origin` for the log if it looks like `scheme://host[:port]`, cut to length. | - | - |
| `request_origin` | Return the origin a request claims to come from, or `None` if it gives none. | - | - |
| `CsrfMiddleware` (class) | Refuse cross-site mutations with `403 CSRF_FAILED` (rules in the module docstring). | - | main |

#### `middleware/security_headers.py`

Pure ASGI middleware that adds browser security headers to every API response (#31).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SecurityHeadersMiddleware` (class) | Add `SECURITY_HEADERS`, `X-Frame-Options: DENY` and `Cache-Control: no-store` unless the route set its own, plus HSTS when built with `hsts=True` (`COOKIE_SECURE`). | - | main |

### `app/models/`
SQLAlchemy models, one per table (see the Database section), plus `enums.py` with every string enum (`Role`, `VerificationStatus`, `RejectionCode`, `BookingStatus`, `QuotaScope`, `EmailTemplate`, `EmailStatus`, `JobRunStatus`, `AuditAction`, `AuditTarget`). The enum values must equal the `CHECK` lists in the migrations and the types in the frontend; tests check both.


#### `models/admin_block.py`

Blocks that close a whole court for a time range (database.md `admin_blocks`).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AdminBlock` (class, UUIDPrimaryKey, CreatedAt, Base) | One blocked court on one IST date; a block on three courts is three rows. | - | models, repositories.admin_blocks, repositories.audit_logs, repositories.audit_targets (+5) |

#### `models/audit_log.py`

Append-only record of every staff mutation, with before/after values (logging.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AuditLog` (class, UUIDPrimaryKey, CreatedAt, Base) | One staff action: who, what, which target, before and after values. Write rows with `repositories.audit_logs.add_audit_log`. | - | models, repositories.analytics, repositories.audit_logs, repositories.personal_data (+3) |

#### `models/booking.py`

Bookings on courts (database.md `bookings`; ADR-008).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Booking` (class, UUIDPrimaryKey, CreatedAt, Base) | One row = one booking of a spot (with `capacity = 1`, the whole court). | - | models, repositories.analytics, repositories.audit_logs, repositories.audit_targets (+17) |

#### `models/email_outbox.py`

Emails queued in the same transaction as the change that triggers them (ADR-005).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `EmailOutbox` (class, UUIDPrimaryKey, CreatedAt, Base) | One queued email; the worker (#74) sends `PENDING` rows and records the outcome. | - | models, repositories.email_outbox, repositories.personal_data, services.email_outbox_admin (+2) |

#### `models/enums.py`

String enums shared by models, schemas and `app/auth/permissions.py`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Role` (class, StrEnum) | `users.role`: one student role and two fixed staff roles (ADR-009). | - | api.v1.admin_staff, api.v1.bookings, api.v1.me, auth.accounts (+21) |
| `VerificationStatus` (class, StrEnum) | `users.verification_status`; staff rows are always `APPROVED`. | - | e2e_fixtures, models.user, repositories.personal_data, repositories.users (+15) |
| `RejectionCode` (class, StrEnum) | `users.rejection_code`: the four ID-card reject reasons (business-rules.md Rule 5). | - | e2e_fixtures, models.user, schemas.admin_users, schemas.me (+7) |
| `BookingStatus` (class, StrEnum) | `bookings.status`: a booking is confirmed or cancelled. | - | models.booking, repositories.analytics, repositories.booking_history, repositories.bookings (+14) |
| `QuotaScope` (class, StrEnum) | `system_settings.quota_scope`: whether the daily quota counts per sport or per court. | - | core.settings_defaults, models.system_settings, schemas.admin_settings, schemas.me (+4) |
| `EmailTemplate` (class, StrEnum) | `email_outbox.template`: the only four emails students get (business-rules.md Rule 7). | - | api.v1.admin_email_outbox, models.email_outbox, repositories.email_outbox, schemas.email_outbox (+6) |
| `EmailStatus` (class, StrEnum) | `email_outbox.status`: the worker moves `PENDING` rows to `SENT` or `FAILED`. | - | api.v1.admin_email_outbox, e2e_fixtures, models.email_outbox, repositories.email_outbox (+3) |
| `JobRunStatus` (class, StrEnum) | `job_runs.status`: one row per daily job and IST day (#78). | - | models.job_run, worker.scheduler |
| `AuditAction` (class, StrEnum) | `audit_logs.action_type`: one value per kind of staff mutation (logging.md). `PRIVACY_PUBLISHED` is a Super admin publishing a new privacy notice. | - | api.audit, api.v1.admin_audit_logs, api.v1.admin_blocks, api.v1.admin_bookings (+31) |
| `AuditTarget` (class, StrEnum) | `audit_logs.target_type`: what `target_id` points at (`VARCHAR`, no `CHECK`). `privacy_notice` rows point at a privacy notice version. | - | api.v1.admin_audit_logs, repositories.audit_logs, repositories.personal_data, repositories.staff_bookings (+20) |

#### `models/job_run.py`

One row per daily job and IST day: the scheduler's run log and its exactly-once guard (#78).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `JobRun` (class, Base) | The outcome of `job_name` on `run_date` (an IST calendar date). | - | models, repositories.email_outbox, worker.scheduler |

#### `models/privacy_version.py`

Published versions of the privacy notice, written by Super admins (21 Dec 2026).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `PrivacyVersion` (class, Base) | One version of the privacy notice a Super admin published; the highest `id` is current. `body` is plain text: a line starting `## ` is a heading, a line starting `- ` a bullet, a blank line separates paragraphs. | - | models, repositories.privacy_versions, services.admin_privacy |

#### `models/program.py`

Academic programmes: the list a student picks from at onboarding (names only, ADR-012).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Program` (class, Base) | A programme (BTech, IMBA, ...); managed by Super admins. | - | models, repositories.audit_logs, repositories.audit_targets |

#### `models/rate_limit_counter.py`

Fixed-window counters shared by every API worker (app/core/rate_limit.py, #30).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `RateLimitCounter` (class, Base) | One row per (key, window). UNLOGGED: lost on a crash, which only resets the counts. | - | core.rate_limit, models |

#### `models/sport.py`

Sports and their venues ("courts" in the UI), with per-court capacity (ADR-008).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Sport` (class, Base) | A sport with optional per-sport overrides of the daily quota and slot length. | - | models, models.booking, repositories.admin_blocks, repositories.analytics (+13) |
| `Venue` (class, Base) | A court or table belonging to one sport: one whole court, booked by one student at a time. | - | models, models.admin_block, models.booking, repositories.admin_blocks (+15) |

#### `models/system_settings.py`

The single `system_settings` row: every booking rule a Super admin can change live.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SystemSettings` (class, Base) | Live-editable booking rules (database.md `system_settings`, business-rules.md). | - | api.deps, api.v1.admin_analytics, api.v1.admin_bookings, api.v1.admin_home (+23) |

#### `models/terms_version.py`

Published versions of the rules & regulations students agree to (R3, #89).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TermsVersion` (class, Base) | One version a Super admin published; the highest `id` is the current one. | - | models, repositories.terms_versions, repositories.users, services.admin_terms |

#### `models/user.py`

Students and staff in one table (database.md `users`; ADR-003, ADR-009).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `normalize_email` | An email as `users.email` stores it: stripped and lowercase (`ck_users_email_lowercase`). | - | repositories.users, schemas.staff, services.auth, services.bootstrap (+2) |
| `tombstone_email` | `deleted-<id as 32 hex digits>@deleted.invalid`: unique per row, lowercase. | - | - |
| `is_tombstone_email` | True for the address of an account whose personal data was deleted (#151). | - | services.activity_log |
| `User` (class, UUIDPrimaryKey, CreatedAt, Base) | A student or a staff member, identified by lowercase AU email. | - | api.v1.admin_blocks, api.v1.admin_bookings, api.v1.admin_email_outbox, api.v1.admin_home (+58) |

### `app/repositories/`
Database queries. Reads, locks and simple writes, with no business rules and no commits; the calling service commits. Lock order matters for booking: users, then sports, then venues (see `repositories/sports.py`).


#### `repositories/admin_blocks.py`

Queries on `admin_blocks`: reads only, no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `find_overlapping` | Blocks on `venue_ids` that overlap the half-open range `[start, end)`. | ValueError | seed.dev, services.bookings |
| `list_for_day` | Blocks on `venue_ids` for one IST `block_date`, ordered by court, then start time. | - | services.bookings, services.roster, services.slot_grid, services.staff_home |
| `list_series` | Every row of one recurring series, ordered by `block_date`, court, then start time. | - | - |
| `UpcomingBlock` (class, NamedTuple) | One `admin_blocks` row with its court and sport names, for the staff Home (#62). | - | services.staff_home |
| `list_upcoming_with_courts` | Blocks that have not ended at `now` (`end_time > now`) and start before `horizon`. | - | services.staff_home |
| `get` | One block by id, read fresh (no lock). | - | seed.dev, services.blocks, services.roster, services.staff_home |
| `list_future_series` | Rows of one series that have not ended at `now` (`end_time > now`), by date and court. | - | services.blocks |
| `lock_by_ids` | The rows `FOR UPDATE`, ordered by date and court, re-read from the database. | - | services.blocks |
| `list_on_dates` | Blocks on the courts whose IST `block_date` is one of `dates`. | - | services.blocks |
| `set_times_and_reason` | One `UPDATE` moving every row to `start`/`end` IST on its own `block_date`. | - | services.blocks |
| `delete_by_ids` | Delete the block rows with these ids in one statement. | - | services.blocks |
| `AdminBlockRow` (class, NamedTuple) | One block row for the admin list: the block with its court name, sport and the name of who created it. | - | - |
| `list_for_admin` | Blocks ending at or after `ends_from` (and dated up to `to_date`), by start time. | - | services.blocks |
| `series_dates` | `(group id, block_date, end_time)` of every row of the groups. | - | services.blocks |

#### `repositories/analytics.py`

Read-only aggregates for `GET /admin/analytics` (#73).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `MonthCounts` (class) | Per-month counts: bookings, played, cancellations, distinct active students and staff bookings. | - | - |
| `month_counts` | Bookings per IST month in the date range, counted in one query (played means CONFIRMED and already ended). | - | services.analytics |
| `period_active_users` | Number of distinct users with a quota-using booking in the range. | - | services.analytics |
| `new_users_by_month` | Students created on an IST date in the range, per month. | - | services.analytics |
| `bookings_by_hour` | Quota-using bookings in the range per start hour (0 to 23). | - | services.analytics |
| `bookings_by_weekday` | Quota-using bookings in the range per weekday (Monday is 0). | - | services.analytics |
| `bookings_by_venue` | Quota-using bookings in the range per court id. | - | services.analytics |
| `courts` | Every court with its sport, for the per-court analytics rows. | - | services.analytics, services.analytics_utilization |
| `CourtSeconds` (class) | Booked and available seconds of one court over the range. | - | services.analytics |
| `court_utilization` | `{venue_id: booked and available seconds}` over the range, computed in SQL. | - | services.analytics, services.analytics_utilization |
| `schedule_audit_details` | `(created_at, details)` of every `SETTINGS_UPDATED` row that carries `effective_at` (a schedule change), oldest first. | - | services.analytics |

#### `repositories/audit_logs.py`

Write and read `audit_logs` rows (logging.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `build_audit_details` | Return `{"before": ..., "after": ..., **extra}` as JSON; `None` before/after is left out. | - | - |
| `add_audit_log` | Add an audit row for a staff mutation to the caller's transaction and flush it. | ValueError | models.audit_log, seed.dev, services.activity_log, services.audit |
| `AuditLogFilters` (class) | Filters of the Activity log; `None` means "any". | - | services.activity_export, services.activity_log |
| `AuditLogRow` (class) | One Activity log row with its actor's current name, email and role (`None` for a system action). | - | services.activity_log |
| `AuditLogPage` (class) | One page of audit rows plus the total that match the filters. | - | - |
| `count_audit_logs` | How many audit rows match `filters` (the list's `total`, the download's row count). | - | services.activity_export |
| `list_audit_logs` | One page of audit rows matching `filters`, newest first (`created_at DESC, id DESC`). `q` matches a sport row by the name its line shows: the stored name and a rename's old name, today's name only for a row that stored none (`_sport_condition`, 24 Dec 2026). Every stored name and label is read as the line reads it: a JSON string, trimmed as Python strips, not blank (`_stored_text`, round 5). | - | services.activity_log |
| `stream_audit_logs` | Every matching row, newest first, in batches of up to `STREAM_BATCH` (500) through one server-side cursor (the download). | - | services.activity_export |
| `latest_stored_labels` | The newest `details.target_label` written for each target that is a JSON string not blank once trimmed as Python strips, returned trimmed (`_stored_text`, 24 Dec 2026). | - | services.activity_log |

#### `repositories/audit_targets.py`

Look up the current names behind Activity log targets (#71): reads only, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `UserName` (class) | A user's current full name and email, for Activity log wording. | - | services.activity_log |
| `CourtName` (class) | A court's name with its sport's name. | - | services.activity_log |
| `BookingTarget` (class) | A booking's student, court and times, for Activity log wording. | - | - |
| `BlockTarget` (class) | A block's court and times, for Activity log wording. | - | - |
| `SeriesTarget` (class) | A recurring block series: its first court (by id), how many courts, and its date range. | - | - |
| `user_names` | Current name and email for each user id (missing ids are left out). | - | services.activity_log |
| `booking_targets` | Student, court and times for each booking id. | - | services.activity_log |
| `venue_names` | Court and sport name for each court id. | - | services.activity_log |
| `sport_names` | Name for each sport id. | - | services.activity_log |
| `program_names` | Name for each programme id (programmes are no longer collected; old audit rows still point at them). | - | services.activity_log |
| `block_targets` | Court and times for each block id. | - | services.activity_log |
| `series_targets` | First court, court count and date range for each recurring block series id. | - | services.activity_log |

#### `repositories/booking_history.py`

Reads behind booking History (#70): queries only, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `statuses_for` | The booking statuses a `status` filter names: any of them; `CANCELLED` is both. | - | services.booking_history |
| `HistoryFilters` (class) | Filters of History; `None` means "any". `now` splits played from upcoming. | - | services.booking_history |
| `HistoryRecord` (class, NamedTuple) | One History row as read from the database: booking, student, court, sport, status, reason and whether staff booked it. | - | services.booking_history |
| `SummaryCounts` (class, NamedTuple) | Bookings, played and cancellations over a History filter. | - | - |
| `count_rows` | Count the bookings that match a History filter. | - | services.booking_history |
| `list_page` | One page of History rows, newest start first. | - | services.booking_history |
| `stream_rows` | Every matching row through a server-side cursor, in batches of up to `STREAM_BATCH` rows. | - | services.booking_history |
| `summarize` | Bookings, played and cancellations over the same filters. | - | services.booking_history |

#### `repositories/bookings.py`

Booking queries for the booking engine (M4): queries only, no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `count_confirmed_overlapping` | Number of `CONFIRMED` bookings (spots taken) on the court overlapping `[start, end)`. | - | seed.dev, services.booking_overrides, services.bookings |
| `taken_spot_numbers` | `spot_no` of each `CONFIRMED` booking on the court overlapping `[start, end)`. | - | seed.dev, services.bookings |
| `user_has_confirmed_overlapping` | Whether the user has a `CONFIRMED` spot on the court overlapping `[start, end)`. | - | services.bookings |
| `count_confirmed_not_ended_by_date` | `CONFIRMED` bookings on every court whose `end_time` is after `now`, per IST date. | ValueError | services.admin_settings |
| `count_confirmed_ending_after_by_user` | `CONFIRMED` bookings with `end_time > after`, counted per user (users with none left out). | - | services.staff |
| `add_booking` | Insert a `CONFIRMED` booking and flush; never commits. | - | services.bookings |
| `lowest_free_spot` | Lowest spot number in `1..capacity` not in `taken`; `None` when every spot is taken. | - | seed.dev, services.bookings |
| `DayBooking` (class, NamedTuple) | The few columns the slot grid reads from a booking; never a user's profile. | - | services.my_bookings, services.quota, services.slot_grid, services.staff_home |
| `list_confirmed_for_venues_on_day` | `CONFIRMED` bookings on the courts for one IST date (`idx_bookings_venue_date`). | - | services.slot_grid, services.staff_home |
| `list_quota_bookings_for_user_on_day` | The user's `CONFIRMED` bookings (the ones that use quota) on one date. | - | services.quota |
| `lock_confirmed_for_user_ending_after` | The user's `CONFIRMED` bookings with `end_time > after`, locked `FOR UPDATE`. | - | services.bookings |
| `count_expiry_cancellations_after` | The user's bookings cancelled as `VERIFICATION_EXPIRED` and dated after `after`. | - | services.me |
| `lock_own_booking` | The user's own booking locked `FOR UPDATE` with its court and sport, else `None`. | - | services.bookings |
| `HomeBookingCounts` (class, NamedTuple) | The booking numbers of the staff Home `today` card (#62); counts only, never who. | - | - |
| `home_booking_counts` | Every booking number of the staff Home in one aggregate query over two dates. | ValueError | services.staff_home |
| `get_booking` | One booking by id, no lock (to find the rows to lock), or `None`. | - | - |
| `lock_booking` | Lock and re-read one booking `FOR UPDATE`, or `None`; its student, court and sport are loaded for the response, the audit row and the cancellation email. | - | services.booking_overrides |
| `list_confirmed_for_venues_ending_after` | `CONFIRMED` bookings on the courts with `end_time > after`, in ascending `id` order. | - | services.sports_admin |
| `MyBookingRow` (class, NamedTuple) | One of the caller's own bookings with its court, sport and the slot's spot count. | - | services.my_bookings |
| `list_my_bookings` | The user's own bookings as `(upcoming, past)`; never anyone else's. | ValueError | services.my_bookings |

#### `repositories/email_outbox.py`

Queue (`enqueue_email`) and claim (`claim_next_due`) `email_outbox` rows (ADR-005).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `validate_typed_payload` | Check `payload` against the template's typed payload (`app/services/email/payloads.py`) before it is persisted, so a wrong call site fails in tests. | ValueError | - |
| `enqueue_email` | Add a `PENDING` email to the caller's transaction and flush it. | - | services.expiry_reminders, services.notifications |
| `SentCounts` (class) | How many emails were sent in the last minute and in the last 24 hours. | - | worker.outbox |
| `claim_next_due` | Lock and return the next due `PENDING` row, or `None` when nothing is due. | - | worker.outbox |
| `lock_send_budget` | Wait for any other worker's send to finish, then hold the send lock until commit. | - | worker.outbox |
| `count_sent` | Count `SENT` rows with `sent_at` in the last minute and the last 24 hours. | - | services.email_outbox_admin, worker.outbox |
| `count_due` | Count `PENDING` rows whose `next_attempt_at` has passed (emails waiting). | - | worker.outbox |
| `mark_sent` | Record a send the server accepted (the caller commits). | - | worker.outbox |
| `mark_retry` | Record a temporary failure: one more attempt, tried again at `next_attempt_at`. | - | worker.outbox |
| `mark_failed` | Record a failure that ends in `FAILED`, the terminal state (counts as an attempt). | - | worker.outbox |
| `defer` | Put the row back for `until` without counting an attempt (quota or auth pause). | - | worker.outbox |
| `delete_finished_older_than` | Delete `SENT` and `FAILED` rows created more than `days` days before `now`. | - | worker.jobs |
| `QueueCounts` (class) | Numbers for the summary: `oldest_due_at` is the oldest `next_attempt_at` already due. | - | - |
| `queue_counts` | Count the queue in one query (rows are never loaded). | - | services.email_outbox_admin |
| `OutboxFilters` (class) | Filters of the email list; `created_from` inclusive, `created_before` exclusive. | - | services.email_outbox_admin |
| `list_emails` | One page of rows, newest first, and the total that matches `filters`. | - | services.email_outbox_admin |
| `get_for_update` | Lock and return one row (so a retry cannot race the worker's claim), or `None`. | - | services.email_outbox_admin |
| `reset_for_retry` | Put a `FAILED` row back to `PENDING` (attempts 0, due now). | - | services.email_outbox_admin |
| `failed_ids` | The ids of `FAILED` rows (created at or after `created_from`), oldest first. | - | services.email_outbox_admin |
| `latest_job_runs` | The newest `job_runs` row (by `run_date`) of each job, by job name. | - | services.email_outbox_admin |

#### `repositories/id_photos.py`

Read of the stored ID photo paths of a student: no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_front_path` | The stored front photo path of the student `user_id`. | - | services.id_photos |
| `get_back_path` | The stored back photo path of the student `user_id`; `None` as `get_front_path`. | - | services.id_photos |

#### `repositories/personal_data.py`

Queries for the personal-data retention job (ADR-011, #151): reads, locks and writes only.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `PurgeCandidate` (class) | What the job needs of one row before it changes it (never logged). | - | - |
| `retention_clock_started_on` | SQL: the IST date a student's 6-month clock started (G28, G29). | - | services.personal_data_retention |
| `lock_batch` | Lock the next `limit` rows with work to do, in `id` order after `after`. | - | services.personal_data_retention |
| `delete_outbox_for` | Delete every `email_outbox` row addressed to `emails` (any status); returns the count. | - | services.personal_data_retention |
| `anonymise_identity` | Delete the student's name and email, in `users` and in the audit rows (G29, G36). | - | services.personal_data_retention |
| `clear_profiles` | Clear the rest of the profile of the students `ids` (their identity is already gone), the terms acceptance and the privacy notice agreement included. | - | services.personal_data_retention |
| `clear_photos` | Clear the photo paths, upload time and consent of `ids` (their files are gone). | - | services.personal_data_retention |

#### `repositories/privacy_versions.py`

Queries on `privacy_versions` (21 Dec 2026): no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `latest` | The most recently published version (the current one), or `None` before the first. | - | services.admin_privacy |
| `latest_version` | The current version string only (for `GET /me`, booking and agreeing), or `None` before the first publication. | - | services.terms |
| `lock_publishing` | Hold the publish lock (a PostgreSQL advisory lock) until the transaction ends, so two publications never pick the same version or both compare with the same "current" text. | - | services.admin_privacy |
| `all_versions` | Every published version string (for picking an unused one). | - | services.admin_privacy |
| `add` | Insert a new version (flushed, not committed). | - | services.admin_privacy |
| `publisher_name` | The full name of whoever published `row` (`None` for a removed account). | - | services.admin_privacy |

#### `repositories/rosters.py`

Reads behind the staff roster and the Today board (#55, #63): queries only, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `RosterCourt` (class, NamedTuple) | A court, active or not, with the sport fields the roster and slot generator need. | - | services.roster |
| `BoardCourt` (class, NamedTuple) | A court on the Today board: `is_active` is false when the court or its sport is closed. | - | - |
| `RosterBooking` (class, NamedTuple) | One `CONFIRMED` booking with its player's name and email. | - | services.roster |
| `list_courts` | The courts with these ids, active or not, with their sport; one query, ordered by id. | - | services.roster |
| `list_board_courts` | The courts of the Today board for one IST date, in one query. | - | services.roster, services.today_board |
| `list_roster_bookings` | `CONFIRMED` bookings on the courts for one IST date, in one query. | - | services.roster |

#### `repositories/sports.py`

Queries on `sports` and `venues`: reads only, no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_active_sport` | The sport with this id if it is active, else `None` (unknown and inactive look alike). | - | services.slot_grid |
| `list_active_venues` | Active courts of one sport, ordered by name, then id. | - | services.slot_grid |
| `list_active_sports_with_venues` | Active sports ordered by name, each with its active courts (ordered by name, then id). | - | services.my_bookings, services.slot_grid, services.staff_home |
| `get_venue` | The court with this id, active or not, without locking it; `None` if unknown. | - | services.bookings |
| `lock_sport_shared` | Lock and re-read a sport `FOR SHARE` until the transaction ends, or `None`. | - | services.bookings |
| `lock_venue` | Lock and re-read a court `FOR UPDATE` until the transaction ends, or `None`. | - | services.bookings |
| `list_all_sports` | Every sport, active or not, ordered by name then id (a short list). | - | services.sports_admin |
| `list_all_venues` | Every court, active or not, ordered by name then id; of one sport when given. | - | services.sports_admin |
| `get_sport` | The sport with this id, active or not, without locking it; `None` if unknown. | - | services.sports_admin |
| `lock_sport_names` | Hold the sport-name advisory lock until the transaction ends (take it first). | - | seed.courts, services.sports_admin |
| `lock_sport_for_update` | Lock and re-read a sport `FOR UPDATE` until the transaction ends, or `None`. | - | services.sports_admin |
| `lock_venues_of_sport` | Lock every court of a sport `FOR UPDATE` in ascending `id` order and re-read them. | - | services.sports_admin |
| `add_sport` | Insert a sport and flush it (`uq_sports_name` may raise `IntegrityError`). | - | seed.courts, services.sports_admin |
| `SportRow` (class, NamedTuple) | One sport with its open courts and the bookings still to come on it. | - | - |
| `list_sports_with_counts` | Every sport, open or closed, by name: its open courts and its upcoming bookings. | - | services.sports_admin |
| `count_open_courts` | Open (`is_active`) courts of one sport. | - | services.sports_admin |
| `count_upcoming_bookings` | `CONFIRMED` bookings with `end_time > now` on any court of one sport. | - | services.sports_admin |
| `add_venues` | Insert whole courts (`capacity` 1, open) with these names in one batch and flush. | - | seed.courts, services.sports_admin |
| `ClosureImpact` (class, NamedTuple) | Bookings a closure would cancel: per court, in all, and the students they belong to. | - | - |
| `closure_impact` | Count the `CONFIRMED` bookings with `end_time > now` on these courts (no rows loaded). | - | services.sports_admin |
| `SampleBooking` (class, NamedTuple) | One booking a closure would cancel: student name, court, times and whether staff booked it. | - | - |
| `sample_closure_bookings` | The first `limit` bookings a closure would cancel, by start time, with names. | - | services.sports_admin |

#### `repositories/staff_bookings.py`

Which bookings a staff member made for themselves (ADR-017, open item 35, 19 Dec 2026).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `booked_by_staff` | `EXISTS` (correlated to `bookings`): the booking's holder booked it as staff. | - | repositories.analytics, repositories.booking_history, repositories.rosters, repositories.sports (+1) |
| `staff_booking_ids` | The ids among `booking_ids` that are staff bookings; one query, none for an empty list. | - | services.blocks |

#### `repositories/system_settings.py`

Queries for the single `system_settings` row (database.md; permissions.md §4).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_system_settings` | Load the settings row from the database, never from a cache. | - | api.deps, api.v1.auth, e2e_fixtures, seed.dev (+6) |
| `get_system_settings_for_update` | Load the settings row and lock it `FOR UPDATE` until the transaction ends. | - | api.deps, services.admin_settings |

#### `repositories/terms_versions.py`

Queries on `terms_versions` (R3, #89): no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `latest` | The most recently published version (the current one), or `None` before the first. | - | services.admin_terms, services.terms |
| `lock_publishing` | Hold the publish lock until the transaction ends, so two publications never pick the same version or both compare with the same "current" text. | - | services.admin_terms |
| `all_versions` | Every published version string (for picking an unused one). | - | services.admin_terms |
| `add` | Insert a new version (flushed, not committed). | - | services.admin_terms |
| `publisher_name` | The full name of whoever published `row` (`None` for the built-in text, a removed account or a personal-data deletion). | - | services.admin_terms |

#### `repositories/users.py`

Queries on `users`: reads, locks and writes only, no business rules, no commits.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `insert_user_if_absent` | `INSERT ... ON CONFLICT (email) DO NOTHING`; return the new id, or `None` if it exists. | - | services.auth, services.staff |
| `get_user_by_email` | Load the user with this email (compared after `normalize_email`), or `None`. | - | services.auth, services.bootstrap, services.staff |
| `get_user_by_id` | Re-read the user row by primary key (no lock), or `None`. | - | services.admin_settings, services.manual_booking, services.staff |
| `super_admin_exists` | True when at least one `super_admin` row exists. | - | services.bootstrap |
| `add_staff_user` | Insert a pre-created staff row (no name, never signed in) and flush it. | - | services.bootstrap |
| `list_staff` | All staff rows (`role <> 'student'`), Super admins then Admins, then name/email. | - | services.staff |
| `get_staff_by_id_for_no_key_update` | Lock and re-read one staff row `FOR NO KEY UPDATE`; `None` for students/unknown ids. | - | services.staff |
| `lock_super_admins_for_no_key_update` | Lock every `super_admin` row `ORDER BY id FOR NO KEY UPDATE` and return them. | - | services.staff |
| `count_signed_in_super_admins` | Count `super_admin` rows that have signed in at least once. | - | services.staff |
| `has_user_references` | True when any foreign key in the database points to `user_id`. | - | services.staff |
| `StudentListStatus` (class, StrEnum) | The `status` filter of `GET /admin/users`. | - | api.v1.admin_users, services.admin_users |
| `StudentPage` (class) | One page of students and the total number matching the filters. | - | - |
| `PendingQueue` (class) | The ID check waiting queue: how many students wait and since when the oldest does. | - | - |
| `escape_like` | `term` with `\`, `%` and `_` escaped, so `LIKE ... ESCAPE '\'` matches it literally. | - | repositories.audit_logs, repositories.booking_history |
| `list_students` | Students matching the filters, in the order of `status`, one page at a time. | - | api.v1.admin_users, services.admin_users |
| `get_student` | The student with `user_id` (approver and rejecter loaded), else `None`. | - | api.v1.admin_users, services.admin_users |
| `get_student_for_no_key_update` | Like `get_student`, but locks the row `FOR NO KEY UPDATE` until the transaction ends. | - | services.admin_users, services.id_photos, services.staff |
| `lock_students_for_no_key_update` | Lock the students among `user_ids` `ORDER BY id FOR NO KEY UPDATE` and return them. | - | services.admin_users |
| `pending_queue` | Size of the ID check waiting queue and the upload time of its oldest entry. | - | services.admin_users, services.analytics, services.staff_home |
| `count_access_ending` | Students whose access ends soon: effectively `APPROVED` on `first_day` (today) with `verified_until <= last_day` (both ends inclusive). | - | services.staff_home |
| `get_for_update` | Lock and re-read one user `FOR NO KEY UPDATE`, or `None`. | - | services.bookings, services.onboarding |
| `replace_id_card` | Store new photo paths and consent and put the student in the ID queue. | - | services.onboarding |

#### `repositories/verification_expiry.py`

Queries for the nightly expiry sweep (#79): lock and expire.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `lock_expiring_students` | Lock up to `limit` `APPROVED` students with `verified_until < today`, by `id`. | - | services.verification_expiry |
| `lock_expired_students_with_late_bookings` | Lock up to `limit` `EXPIRED` students that still hold a `CONFIRMED` booking dated after their `verified_until` (left by a missed run or a changed date), by `id`, starting after `after_id` (so one run visits each student once,... | - | services.verification_expiry |
| `mark_expired` | Set `EXPIRED` on locked students (`verified_until` is left as it is). | - | services.verification_expiry |
| `lock_bookings_after_expiry` | Lock the `CONFIRMED` bookings of `user_ids` dated after the owner's `verified_until`, all in one `ORDER BY id FOR UPDATE` (bookings only; the caller holds the users). | - | services.verification_expiry |

### `app/schemas/`
Pydantic models for request bodies and responses, one module per area. Request models reject unknown fields. Text fields are cleaned (`text.py`); dates must be `YYYY-MM-DD` (`dates.py`). Used by the handlers in `api/v1` and by services that build responses.


#### `schemas/admin_settings.py`

Booking rules schemas (`/api/v1/admin/settings`, api-design.md; #69).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AdminSettings` (class, _ResponseModel) | Every booking rule in `system_settings` (database.md), plus who saved it last and when. | - | api.v1.admin_settings, services.admin_settings |
| `SettingsUpdateResult` (class, _ResponseModel) | Response of `PATCH /api/v1/admin/settings`: the saved rules and plain warnings. | - | api.v1.admin_settings, services.admin_settings |

#### `schemas/admin_users.py`

ID checks bodies and responses: `/admin/users` and bulk approve (api-design.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `ProposedUntilSource` (class, StrEnum) | Where `proposed_verified_until` comes from (booking-engine.md §5). | - | services.verification |
| `ApproveStudentRequest` (class, _ResponseModel) | Body of `PATCH /admin/users/{id}/status` to approve (api-design.md "ID Checks"). | - | api.v1.admin_users |
| `BulkApproveStudent` (class, _ResponseModel) | One student picked on "Approve several at once" and the photos the approver looked at. | - | services.admin_users |
| `BulkApproveRequest` (class, _ResponseModel) | Body of `POST /admin/users/bulk-approve` (api-design.md "ID Checks"; #41). | - | api.v1.admin_users |
| `BulkSkipReason` (class, StrEnum) | Why a student in a bulk approval was left out. | - | services.admin_users |
| `VerifiedUntilSource` (class, StrEnum) | Where an approved `verified_until` came from (also the audit row's `details.source`). | - | services.admin_users |
| `BulkApprovedStudent` (class, _ResponseModel) | A student the bulk approval approved, with the date they can book until. | - | services.admin_users |
| `BulkSkippedStudent` (class, _ResponseModel) | A student the bulk approval left as they were, and why. | - | services.admin_users |
| `BulkApproveResult` (class, _ResponseModel) | Response of `POST /admin/users/bulk-approve`: partial success is normal. | - | api.v1.admin_users, services.admin_users |
| `visible_length` | How many characters of `value` the student can see (spaces count, invisible ones don't). | - | services.blocks, services.booking_overrides, services.email.formatting, services.email.payloads |
| `clean_reason` | Plain text for the student: each run of line breaks or tabs becomes one space, direction controls and other control characters are removed, then spaces and invisible characters are trimmed from both ends. | - | schemas.booking, services.auth, services.blocks, services.booking_overrides (+2) |
| `checked_reason` | The text a student reads as the reason, cleaned (`clean_reason`) and length-checked. | ValueError | - |
| `RejectStudentRequest` (class, _ResponseModel) | Body of `PATCH /admin/users/{id}/status` to reject an ID or stop access (api-design.md "ID Checks"; #40, #42). | - | - |
| `UpdateVerificationRequest` (class, _ResponseModel) | Body of `PATCH /admin/users/{id}/verification` (api-design.md "ID Checks"; #42). | - | api.v1.admin_users |
| `StaffRef` (class, _ResponseModel) | A staff member named on a student: who approved or rejected. | - | services.admin_users |
| `StudentRejection` (class, MeRejection) | The `/me` rejection plus who rejected (staff may see it; students never do). | - | services.admin_users |
| `AdminStudent` (class, _ResponseModel) | One student on the ID checks pages. | - | api.v1.admin_users, services.admin_users |
| `AdminStudentList` (class, _ResponseModel) | A page of students plus the waiting-queue header numbers. | - | api.v1.admin_users, services.admin_users |

#### `schemas/analytics.py`

Response of `GET /admin/analytics` (#73; api-design.md "Home & Numbers").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AnalyticsTotalsOut` (class, BaseModel) | Totals over the range: bookings, played, cancellations and staff bookings. | - | services.analytics |
| `AnalyticsMonthOut` (class, BaseModel) | One month: bookings, cancellations, active students and new students. | - | services.analytics |
| `AnalyticsCourtOut` (class, BaseModel) | One court: bookings, booked and available minutes and utilisation percentage. | - | services.analytics |
| `AnalyticsHourOut` (class, BaseModel) | Bookings starting in one hour of the day. | - | services.analytics |
| `AnalyticsWeekdayOut` (class, BaseModel) | Bookings on one weekday (Monday is 0). | - | services.analytics |
| `AnalyticsOut` (class, BaseModel) | Response of GET /admin/analytics: totals, months, courts, hours and weekdays. | - | api.v1.admin_analytics, services.analytics |

#### `schemas/audit_logs.py`

Activity log response: `GET /api/v1/admin/audit-logs` (api-design.md; #71).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AuditLogItem` (class, _ResponseModel) | One staff change. Actor fields are the actor's *current* profile; all four are `null` for a system action (CLI, worker). | - | services.activity_log |
| `AuditLogList` (class, _ResponseModel) | A page of the Activity log, newest first. | - | api.v1.admin_audit_logs, services.activity_log |

#### `schemas/auth.py`

`POST /auth/google` request body (api-design.md "Health & Auth").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `GoogleSignInRequest` (class, BaseModel) | The Google ID token (JWT) from Google Identity Services. | - | api.v1.auth |

#### `schemas/blocks.py`

Block courts schemas: `/admin/blocks` (api-design.md "Block Courts"; #64).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `BlockRecurrence` (class, _StrictModel) | Weekly repeat: `weekdays` are 0 = Monday ... 6 = Sunday (Python `date.weekday()`). | - | services.blocks |
| `BlockCreateRequest` (class, _StrictModel) | Body of `POST /admin/blocks` and the preview: one of `dates` / `recurrence`. | - | api.v1.admin_blocks, services.blocks |
| `BlockUpdateRequest` (class, _StrictModel) | Body of `PATCH /admin/blocks/{id}`: times and reason only; courts and dates are fixed. | - | api.v1.admin_blocks, services.blocks |
| `BlockCreated` (class, _StrictModel) | `201` of `POST /admin/blocks`. | - | api.v1.admin_blocks, services.blocks |
| `BlockUpdated` (class, _StrictModel) | `200` of `PATCH /admin/blocks/{id}?confirm=true`: the same counts as create. | - | api.v1.admin_blocks, services.blocks |
| `BlockConflict` (class, _StrictModel) | An existing block a planned row would overlap (same court, same date). | - | services.blocks |
| `AffectedBooking` (class, _StrictModel) | A booking the block would cancel. Names only; never an email or phone number. | - | services.blocks |
| `BlockCreatePreview` (class, _BlockPreview) | `200` of `POST /admin/blocks/preview`; counts are exact even when truncated. | - | api.v1.admin_blocks, services.blocks |
| `BlockUpdatePreview` (class, _BlockPreview) | `200` of `PATCH` with `confirm` left `false`: nothing was written. | - | api.v1.admin_blocks, services.blocks |
| `BlockDeleted` (class, _StrictModel) | `200` of `DELETE /admin/blocks/{id}`. | - | api.v1.admin_blocks, services.blocks |
| `BlockSeries` (class, _StrictModel) | A recurring series seen from one of its rows, derived from the group's rows. | - | services.blocks |
| `BlockItem` (class, _StrictModel) | One row of `GET /admin/blocks`: one court on one date. | - | services.blocks |
| `BlockList` (class, _StrictModel) | Response of GET /admin/blocks: the list of block rows (`items`). | - | api.v1.admin_blocks, services.blocks |

#### `schemas/booking.py`

Schemas for the student booking endpoints (api-design.md "Student Booking").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `VenueOut` (class, BaseModel) | An active court in `GET /sports`. | - | services.slot_grid |
| `SportOut` (class, BaseModel) | An active sport with its overrides and active courts (`GET /sports`). | - | api.v1.slots, services.slot_grid |
| `SlotOut` (class, BaseModel) | One slot of one court: live counts and the caller's own state. | - | services.slot_grid |
| `VenueSlotsOut` (class, BaseModel) | One active court with its slots in time order. | - | services.slot_grid |
| `SlotGridOut` (class, BaseModel) | `GET /slots`: the availability grid for one sport and date. | - | api.v1.slots, services.slot_grid |
| `BookingCreate` (class, BaseModel) | `POST /bookings` body. The client never sends `spot_no`, `user_id` or `booking_date`. `companions` is 0 to `MAX_COMPANIONS` (50, every sport; 25 Dec 2026). | - | api.v1.bookings |
| `BookingCancel` (class, BaseModel) | `POST /bookings/{id}/cancel` body (optional): the student's reason, at most 200 characters. | - | api.v1.bookings |
| `BookingOut` (class, BaseModel) | One booking plus its slot's counts. | - | api.v1.admin_bookings, api.v1.bookings, schemas.manual_booking, schemas.my_bookings (+3) |

#### `schemas/booking_override.py`

`POST /admin/bookings/{id}/override` request and response (api-design.md; #56, #57).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `BookingOverrideRequest` (class, BaseModel) | `reason` is checked by the service, not here, so a bad one is `400 INVALID_OVERRIDE`. | - | api.v1.admin_bookings |
| `OverriddenBooking` (class, _ResponseModel) | The booking after an override: id, status, spot number and cancellation reason. | - | services.booking_overrides |
| `OverriddenSlot` (class, _ResponseModel) | Counts of the booking's slot on its court; `spots_left = max(capacity - booked, 0)`. | - | services.booking_overrides |
| `BookingOverrideResult` (class, _ResponseModel) | Response of the override: the changed `booking` and its `slot` counts. | - | api.v1.admin_bookings, services.booking_overrides |

#### `schemas/email_outbox.py`

Email problems for Super admins: `/api/v1/admin/email-outbox` (api-design.md; #81).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `JobRunSummary` (class, _ResponseModel) | The latest `job_runs` row of one daily job (#78). | - | services.email_outbox_admin |
| `EmailOutboxSummary` (class, _ResponseModel) | Queue health. `failed_last_7_days` counts `FAILED` rows created in the last 7 days. | - | api.v1.admin_email_outbox, services.email_outbox_admin |
| `EmailOutboxItem` (class, _ResponseModel) | One queued email. Datetimes are ISO 8601 in IST. | - | api.v1.admin_email_outbox, services.email_outbox_admin |
| `EmailOutboxList` (class, _ResponseModel) | A page of emails, newest first. | - | api.v1.admin_email_outbox, services.email_outbox_admin |

#### `schemas/history.py`

Booking history response: `GET /api/v1/admin/bookings/history` (api-design.md; #70).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `HistoryStatus` (class, StrEnum) | The `status` filter: one booking status, or `CANCELLED` for both cancelled ones. | - | api.v1.admin_bookings, repositories.booking_history, services.booking_history |
| `HistoryOutcome` (class, StrEnum) | The `outcome` filter (the chips on the History page). | - | api.v1.admin_bookings, repositories.booking_history, services.booking_history |
| `HistoryItem` (class, _ResponseModel) | One booking row of History: student, court, sport, times, status, outcome (played, upcoming, cancelled), reason and whether staff booked it. | - | services.booking_history |
| `HistoryUserSummary` (class, _ResponseModel) | Counts for the one student in `user_id`, over the same filters as the list. | - | services.booking_history |
| `HistoryPage` (class, _ResponseModel) | A page of History rows, the total, and the one-student summary when filtered by student. | - | api.v1.admin_bookings, services.booking_history |

#### `schemas/manual_booking.py`

`POST /admin/bookings/manual` body (api-design.md "Today & Bookings", #284).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `ManualBookingCreate` (class, BaseModel) | Book one spot for `user_id` in `[start_time, end_time)` on `venue_id`. `companions` is 0 to `MAX_COMPANIONS` (50), as for `BookingCreate`. | - | api.v1.admin_bookings |

#### `schemas/me.py`

`GET /me` response body (api-design.md "Health & Auth"), also the `POST /auth/google` body.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `MeRejection` (class, _ResponseModel) | Why the student's ID photos were not accepted ("Photos not accepted", S11). | - | schemas.admin_users, services.me |
| `MeTerms` (class, _ResponseModel) | The student's acceptance of the terms and conditions (#150, G27; `GET /terms`) and, since 22 Dec 2026, of the privacy notice (`privacy_current_version`, `privacy_accepted_version`, `privacy_accepted_at`); `must_accept` is true while either is owed. | - | services.me |
| `MeSettings` (class, _ResponseModel) | The `system_settings` values the student and staff screens need, read on every request. | - | services.me |
| `MeResponse` (class, _ResponseModel) | The signed-in user: who they are, where the app routes them and what it may show. | - | api.v1.auth, api.v1.me, services.me |

#### `schemas/my_bookings.py`

Schemas for `GET /me/bookings` and `GET /me/quota/today` (api-design.md "Student Booking").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `MyBookingsOut` (class, BaseModel) | `upcoming` and `past` of `BookingOut` (each with its #52 cancel window) and the server's IST clock, so "Free cancellation until ..." never trusts the device clock. | - | api.v1.me_bookings, services.my_bookings |
| `SportQuotaOut` (class, BaseModel) | One sport's daily quota for the caller: used, limit, remaining. | - | services.my_bookings |
| `VenueQuotaOut` (class, BaseModel) | One court's daily quota for the caller: used, limit, remaining (per-court scope). | - | services.my_bookings |
| `QuotaOut` (class, BaseModel) | Response of GET /me/quota/today: the date, the quota scope, per-sport and per-court use, and courts used against `max_courts_per_day`. | - | api.v1.me_bookings, services.my_bookings |

#### `schemas/privacy.py`

Privacy notice bodies: `GET /privacy` and `GET`/`POST /admin/privacy` (21 Dec 2026). `PRIVACY_BODY_MAX_LENGTH` is 20,000 characters; `BUILT_IN_PRIVACY_VERSION` is `built-in`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `clean_body` | The notice as stored: Unix line endings, each line cleaned as plain text (`clean_text_line`), at most one blank line in a row and none at the ends, composed (NFC), 1-20,000 characters. | ValueError | - |
| `PrivacyNotice` (class, BaseModel) | `GET /privacy`: the published notice, or `body: null` (version `built-in`) before the first publication. | - | api.v1.privacy, services.admin_privacy |
| `AdminPrivacy` (class, PrivacyNotice) | `GET`/`POST /admin/privacy`: the notice as the editor sees it, plus `published_by_name`. | - | api.v1.admin_privacy, services.admin_privacy |
| `PublishPrivacyRequest` (class, BaseModel) | Body of `POST /admin/privacy`: the whole notice as text (`body`) and `based_on_version`, the version the editor was opened on (`built-in` before the first publication). | - | api.v1.admin_privacy |

#### `schemas/roster.py`

Staff roster responses: `GET /admin/bookings/roster` (#55), reused by the Today board (#63).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `RosterPlayer` (class, _ResponseModel) | One `CONFIRMED` booking overlapping the slot, with who holds it. | - | schemas.today_board, services.roster |
| `RosterSlot` (class, _ResponseModel) | One court's slot (a bookable or blocked segment of the slot generator) and its players. | - | api.v1.admin_bookings, schemas.today_board, services.roster, services.today_board |

#### `schemas/sports_admin.py`

Sports & courts schemas: `/admin/sports` (Super admin, ADR-014, decision of 18 Dec 2026).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `clean_sport_name` | A sport name as typed: composed (NFC), trimmed, runs of spaces made one, 1-50 characters, at least one letter in any script (`NAME_NO_LETTER_MESSAGE`, 22 Dec 2026). | ValueError | - |
| `sport_name_key` | What two sport names are compared by: equal keys are the same name (`409`). | - | services.sports_admin |
| `CreateSportRequest` (class, _StrictModel) | Body of `POST /admin/sports`: a name and how many whole courts it has. | - | api.v1.admin_sports |
| `UpdateSportRequest` (class, _StrictModel) | Body of `PATCH /admin/sports/{id}`: any of the three; a key left out stays as it is. | - | api.v1.admin_sports |
| `AdminSport` (class, _StrictModel) | A sport as the Super admin sees it, open or closed. | - | api.v1.admin_sports, services.sports_admin |
| `AffectedBooking` (class, _StrictModel) | One booking a change would cancel (times in IST). | - | services.sports_admin |
| `AffectedCourt` (class, _StrictModel) | A court a change retires or closes and the bookings it would cancel there. | - | services.sports_admin |
| `SportChangePreview` (class, _StrictModel) | `PATCH /admin/sports/{id}?preview=true`: what the same body would cancel; saves nothing. | - | api.v1.admin_sports, services.sports_admin |
| `SportChangeResult` (class, _StrictModel) | `PATCH /admin/sports/{id}`: the saved sport and what the change cancelled. | - | api.v1.admin_sports, services.sports_admin |

#### `schemas/staff.py`

Staff & roles request and response schemas (`/api/v1/admin/staff`, api-design.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AddStaffRequest` (class, _StrictModel) | Body of `POST /api/v1/admin/staff`; role defaults to least privilege (`admin`). Refuses an address with a `+` part before the `@` (`PLUS_ADDRESS_MESSAGE`, 22 Dec 2026). | - | api.v1.admin_staff |
| `UpdateStaffRequest` (class, _StrictModel) | Body of `PATCH /api/v1/admin/staff/{id}` (staff roles only; removing uses DELETE). | - | api.v1.admin_staff |
| `StaffMember` (class, _StrictModel) | One row of the Staff & roles table and the response from add / role-change; includes `upcoming_bookings_count` (22 Dec 2026). | - | api.v1.admin_staff, services.staff |
| `StaffList` (class, _StrictModel) | Response wrapper of `GET /api/v1/admin/staff`. | - | api.v1.admin_staff, services.staff |

#### `schemas/staff_home.py`

Response of `GET /admin/home`: the staff Home's cards and today's numbers (#62).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `IdsWaitingOut` (class, BaseModel) | The ID check waiting queue: `PENDING` students with both ID photos on file. | - | services.staff_home |
| `StartingSoonSlotOut` (class, BaseModel) | One open (not blocked) slot of an active court that starts at `starting_soon.start`. | - | services.staff_home |
| `StartingSoonOut` (class, BaseModel) | The next slot start after now, today: every court's slot then, with totals. | - | services.staff_home |
| `UpcomingBlockOut` (class, BaseModel) | One block, or several block rows with the same date, times and reason (a multi-court block), shown as one item. | - | services.staff_home |
| `UpcomingBlocksOut` (class, BaseModel) | The next few blocks (at most 3 items) and how many there are in the next 7 days. | - | services.staff_home |
| `TodayNumbersOut` (class, BaseModel) | Today's numbers (IST), shown to every staff role. | - | services.staff_home |
| `StaffHomeOut` (class, BaseModel) | Response of GET /admin/home: the cards and today's numbers. | - | api.v1.admin_home, services.staff_home |

#### `schemas/terms.py`

`GET /terms` response body: the current version of the terms and conditions (#150, G27).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TermsResponse` (class, BaseModel) | The text a student accepts before they send ID photos (every time), and its version. | - | api.v1.terms |
| `AcceptTermsRequest` (class, BaseModel) | Body of `POST /me/terms`: the student ticked "I have read and agree" (#150, ADR-014): `terms_accepted`, `terms_version` and (required since 22 Dec 2026) `privacy_version`, the privacy notice version they were shown. | - | api.v1.me |
| `clean_rule` | One rule as stored: composed (NFC), trimmed, 1-500 characters of plain text. | ValueError | - |
| `without_locked_rules` | The editable rules: `rules` without any copy of a locked rule (decided 16 Dec 2026). | ValueError | - |
| `PublishTermsRequest` (class, BaseModel) | Body of `POST /admin/terms`: the full list of editable rules to publish as a new version (any locked rules, none since #291, are added first by the server), and `based_on_version`: the version the editor was opened on. | - | api.v1.admin_terms |
| `AdminTerms` (class, BaseModel) | The rules students agree to now, for `GET`/`POST /admin/terms`. | - | api.v1.admin_terms, services.admin_terms |

#### `schemas/text.py`

Plain-text hygiene shared by request schemas that take free text (terms rules, #89).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `clean_text_line` | `value` composed (NFC) and trimmed, as plain single-line-safe text, possibly empty. | ValueError | schemas.privacy, schemas.sports_admin, schemas.terms |

#### `schemas/today_board.py`

The staff Today board: `GET /admin/bookings/today` (#63).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TodaySlot` (class, _ResponseModel) | One slot (bookable or blocked segment) of one court, as `GET /admin/bookings/roster`. | - | services.today_board |
| `TodayVenue` (class, _ResponseModel) | One court on the board with every slot of the date, in time order. | - | services.today_board |
| `TodayBoard` (class, _ResponseModel) | `GET /admin/bookings/today`: every court and slot of one IST date with its players. | - | api.v1.admin_bookings, services.today_board |

### `app/services/`
The business rules. Each public function does one use case in one transaction and commits (or says it does not). This is where booking, cancellation, ID checks, blocks, settings, staff roles, emails and retention are implemented. `services/email/` renders and sends emails. Rules are described in the product documents; the code for each rule is here.


#### `services/activity_export.py`

The Activity log as a spreadsheet: `GET /admin/audit-logs?format=csv|xlsx` (api-design.md, 22 Dec 2026). Every row the page would list, newest first, with the page's own summaries; text cells cleaned and guarded against formulas; at most 100,000 rows.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `export_filename` | `ahmedabad-university-sports-activity_<from>_<to>.<ext>` (see `spreadsheets.export_filename`). | - | api.v1.admin_audit_logs |
| `who` | The page's "Who": a name, else the email, "Deleted user", or "System (automatic)". | - | - |
| `details_text` | The redacted `details` as compact JSON (names kept readable); empty for `{}`. | - | - |
| `csv_cells` | One CSV row: "When" as IST `YYYY-MM-DD HH:MM`, then the guarded text. | - | - |
| `xlsx_values` | One Excel row: "When" as an IST wall-clock datetime, then the text as written, no guard apostrophe (cut to Excel's 32,767-character cell limit); `xlsx_file` stores each as a quote-prefixed text cell. | - | - |
| `count_for_export` | The number of rows a download would hold; `422` above `MAX_EXPORT_ROWS`. | VALIDATION_ERROR | api.v1.admin_audit_logs |
| `csv_chunks` | The CSV file (UTF-8 with a BOM): the header first, then one chunk per batch of rows. | - | api.v1.admin_audit_logs |
| `xlsx_file` | The workbook (one "Activity" sheet, frozen header, auto-filter), rewound for reading. | ClientGoneError | api.v1.admin_audit_logs |
| `log_export` | `activity.exported`: who, which filters, how many rows (no names, emails, search text or target id). | - | api.v1.admin_audit_logs |

#### `services/activity_log.py`

The Activity log: who changed what, when, before and after (api-design.md; #71).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `redact_details` | `details` with secret-named keys, ID photo paths and JWT-like strings masked. | - | - |
| `court_label` | `Badminton Court 1`; `Table Tennis · Table 1` when the court name lacks the sport. | - | - |
| `build_filters` | Validate and normalise the Activity log query (`422 VALIDATION_ERROR` when it is bad). | VALIDATION_ERROR | api.v1.admin_audit_logs |
| `list_activity` | One page of the Activity log, newest first. | - | api.v1.admin_audit_logs |
| `build_items` | The API items for some rows: labels looked up once for all of them, then each summary. | - | - |
| `resolve_rows` | The queries the items need, and the rows copied out of the ORM as plain data. | - | services.activity_export |
| `items_from` | The API items for one resolved batch: CPU work only, so it runs in a worker thread. | - | services.activity_export |

#### `services/admin_privacy.py`

The privacy notice a Super admin publishes (21 Dec 2026). Since 22 Dec 2026 (product owner, amending ADR-019) a new notice asks everyone, students and staff who book, to agree again on `/terms` before their next booking or photo upload, like new terms; publishing rewrites no user row, people are asked by comparison (`services.terms.agreement_due`). An identical text is a no-op and asks nobody. Versions are numbered like the terms (`services.admin_terms.next_version`). The Activity log reads a publication as "<name> published a new privacy notice (version …)" (`services.audit_summaries`).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_privacy` | The current notice for everyone (no publisher name); version `built-in` with `body: null` before the first publication. | - | api.v1.privacy |
| `get_admin_privacy` | The current notice as the editor sees it, with the publisher's name. | - | api.v1.admin_privacy |
| `publish_privacy` | Publish `body` (cleaned by the schema) as the new current notice and say whether a version was created. Under the publish lock: text equal to the current notice writes nothing; a stale `based_on_version` is refused; else one new row and one `PRIVACY_PUBLISHED` audit row (target `privacy_notice`, the version; before and after hold the version and the full text), then commit. | PRIVACY_VERSION_CHANGED | api.v1.admin_privacy |

#### `services/admin_settings.py`

Booking rules: read and live-update `system_settings` (`/admin/settings`, #69).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `settings_values` | Every editable setting of `row` as stored. | - | - |
| `build_admin_settings` | The `GET /admin/settings` body for `row`; times as `"HH:MM"`, `updated_at` IST. | - | - |
| `get_admin_settings` | Every booking rule, read from the database for this request. | - | api.v1.admin_settings |
| `bookings_keep_times_warning` | The warning that booked spots keep their times, or `None` when there are none. | - | - |
| `update_settings` | Apply a partial `PATCH /admin/settings` body; Super admins only (checked by the route). A `based_on_updated_at` that is not the stored `updated_at` is refused when the body would change something, before validation; a body without it saves as before (22 Dec 2026). | SETTINGS_CHANGED, INVALID_SETTINGS | api.v1.admin_settings |

#### `services/admin_terms.py`

Rules & regulations a Super admin publishes (R3, decided 14 Dec 2026; #89).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `editable_rules` | A version's rules without the locked ones: what the editor shows and edits. | - | - |
| `next_version` | The version for a publication on `on_date` (`YYYY-MM-DD` in IST): the date itself, or `<date>.2`, `<date>.3`... when that date's version exists. | - | services.admin_privacy |
| `get_admin_terms` | The current version; the built-in text (no publisher, no date) before the first publish. | - | api.v1.admin_terms |
| `publish_terms` | Publish the editable `rules` (cleaned by the schema, locked ones already left out) as the new current version, which stores the locked rules first and then `rules`. | TERMS_VERSION_CHANGED | api.v1.admin_terms |

#### `services/admin_users.py`

ID checks: the student queue and one student's record (#38), approve (#39), reject (#40), bulk approve (#41) and corrections, expiry changes and revocation (#42).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `build_student_item` | The response item for `student`, whose approver and rejecter must be loaded. | - | - |
| `list_students` | One page of the ID checks list plus the waiting-queue header (api-design.md "ID Checks"). | VALIDATION_ERROR | api.v1.admin_users |
| `get_student_detail` | One student's record; `404 NOT_FOUND` for staff and unknown ids. | NOT_FOUND | api.v1.admin_users |
| `approve_locked_student` | Approve `student`, who must already be locked `FOR NO KEY UPDATE` (and re-read). | ID_PHOTOS_CHANGED, INVALID_ONBOARDING, INVALID_STATUS_TRANSITION | - |
| `approve_student` | Approve one student in one transaction and return the updated item (#39). | INVALID_STATUS_TRANSITION, NOT_FOUND, mapped | api.v1.admin_users |
| `bulk_approve_students` | Approve several waiting students in one transaction ("Approve several at once", #41). | mapped | api.v1.admin_users |
| `reject_locked_student` | Reject a `PENDING` student, or stop an `APPROVED` / `EXPIRED` one's access (#40, #42). | ID_PHOTOS_CHANGED, INVALID_ONBOARDING, VALIDATION_ERROR | - |
| `reject_student` | Reject one waiting student, or revoke an approved one, in one transaction (#40, #42). | INVALID_STATUS_TRANSITION, NOT_FOUND, mapped | api.v1.admin_users |
| `update_verification` | Set or move `verified_until` (#42). | INVALID_ONBOARDING, INVALID_STATUS_TRANSITION, NOT_FOUND, mapped | api.v1.admin_users |

#### `services/analytics.py`

`GET /admin/analytics`: usage numbers for History & export (#73).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `validate_range` | Check the date range is ordered and at most 366 days. | VALIDATION_ERROR | - |
| `months_in` | The 'YYYY-MM' months from the first date's month to the last date's month. | - | - |
| `build_timeline` | Rebuild the opening hours over time from the schedule-change audit rows. | - | - |
| `top_hours` | The three busiest and three quietest listed hours. | - | - |
| `get_analytics` | Build the whole GET /admin/analytics body: monthly counts, totals, courts, hours and weekdays. | - | api.v1.admin_analytics |

#### `services/analytics_utilization.py`

Court utilisation for `GET /admin/analytics` (#73; booking-engine.md section 1).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Hours` (class) | Opening hours (IST wall-clock): `opening_time < closing_time`. | - | services.analytics |
| `ScheduleChange` (class) | From `effective_at` on, `hours` are in force. | - | services.analytics |
| `ScheduleTimeline` (class) | The opening hours over time: `initial` until the first change, then each change. | - | services.analytics |
| `ScheduleTimeline.periods()` | `(from, until, hours)` periods (`None` = unbounded), in order. | - | - |
| `merge` | Sorted, non-overlapping union; touching intervals join. | - | - |
| `clip` | The parts of `intervals` inside `bounds` (both already merged). | - | - |
| `minutes` | Total length of `intervals` in minutes (they must not overlap). | - | - |
| `operating_windows` | The opening windows in force on IST `day`, merged: each period's hours, cut to the moments that period lasted. | - | - |
| `CourtMinutes` (class) | One court over the range: `booked` player-minutes and `available` capacity-minutes. | - | services.analytics |
| `utilization_pct` | `booked / available x 100` to 1 decimal; `0.0` when `available <= 0`. | - | services.analytics |
| `days_between` | Every date from first to last, inclusive. | - | - |
| `court_minutes` | Booked and available minutes of one court over `days`. | - | repositories.analytics, services.analytics |

#### `services/audit.py`

Audit helper used by every staff mutation (logging.md "Database Audit Trail").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AuditEntry` (class) | One target of a bulk operation, with its own changed fields. | - | - |
| `changed_fields` | Return `(before, after)` limited to the keys whose value changed. | - | services.admin_settings, services.admin_users, services.blocks, services.sports_admin |
| `record_audit` | Add one audit row to `session` (flushed, never committed) and return it. | - | services.activity_log, services.admin_privacy, services.admin_settings, services.admin_terms (+13) |
| `record_audit_batch` | Write one audit row per affected target, all sharing `details.batch_id` (a UUID). | - | - |

#### `services/audit_summaries.py`

One plain-English sentence per Activity log row (logging.md "Reading the Activity log"; #71). Since 22 Dec 2026 a sport line uses the name stored in the row (`after.name`: the name it was added with, or a rename's new name), then `details.sport_name` (stored by `update_sport` on every `SPORT_UPDATED` row since 23 Dec 2026, so a close, reopen or courts line keeps the name it had), and only then the sport's current name (rows written before that), so renaming a sport does not rewrite older lines.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TargetInfo` (class) | What the Activity log shows for a row's target. | - | services.activity_log |
| `TargetInfo.subject()` | The name when known, else the label. | - | - |
| `SummaryContext` (class) | Everything a template may use. | - | services.activity_log |
| `SummaryContext.changed_keys()` | Keys of `before` and `after`, in order, without context keys. | - | - |
| `SummaryContext.value()` | `details[key]`, else `details.after[key]` (blocks keep their fields in either). | - | - |
| `day_month` | Format a date as `11 Dec`. | - | services.activity_log |
| `time_words` | Format a time as `4:00 PM` in IST. | - | services.activity_log |
| `fallback_summary` | The sentence for an action without a template. | - | - |
| `summarize` | The row's sentence; the generic fallback for an unknown action or a template error. | - | services.activity_log |

#### `services/auth.py`

Google sign-in: verify the ID token, apply the AU account rules, find or create the user.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SignInOutcome` (class, StrEnum) | The `outcome` field of the one log line written per sign-in attempt. | - | - |
| `SignInError` (class, ApiError) | A refused or failed sign-in; the error response is never cached, like every auth reply. | - | api.v1.auth |
| `clean_full_name` | `value` as a name we store and show: cleaned like a reject reason (`clean_reason`, E2). | - | - |
| `full_name_from_identity` | The name stored for a new user (or a pre-created staff row that has none). | - | - |
| `resolve_new_user_role` | The role a first sign-in creates for `email` (lowercase). | - | - |
| `sign_in_with_google` | Verify `id_token`, check it is an AU account, and find or create its `users` row. | DOMAIN_RESTRICTED, UNAUTHENTICATED, SignInError | api.v1.auth |

#### `services/blocks.py`

Blocks CRUD with weekly recurrence (booking-engine.md §3; #64).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `PlannedBlock` (class) | One block row to write: a court on one IST date. | - | - |
| `BlockPlan` (class) | A validated create request expanded into rows (courts x dates). | - | - |
| `BlockPlan.intervals()` | One `[start, end)` per date; the same for every court, so courts are not repeated. | - | - |
| `clean_block_reason` | The reason students see on the slot and in the email (decision H22). | _invalid | - |
| `expand_recurrence` | Every date from `from_date` to `to_date` whose weekday is listed (0 = Monday). | INVALID_BLOCK_RANGE | - |
| `plan_blocks` | Validate a create request and expand it into rows. | INVALID_BLOCK_RANGE, NOT_FOUND | - |
| `find_block_conflicts` | Existing blocks overlapping any planned row on the same court, ordered by date and court. | - | - |
| `create_blocks` | `POST /admin/blocks`: validate, lock, write, preempt, audit, commit. | - | api.v1.admin_blocks |
| `update_block` | `PATCH ...` with `confirm: true`: change times and/or reason of one row or the series. | - | api.v1.admin_blocks |
| `delete_block` | `DELETE`: remove one row or the series' rows not ended; bookings stay cancelled. | - | api.v1.admin_blocks |
| `preview_create` | `POST /admin/blocks/preview`: what saving would do. | - | api.v1.admin_blocks |
| `preview_update` | `PATCH` without `confirm`: the same validation as the edit, for the new times. | - | api.v1.admin_blocks |
| `list_blocks` | `GET /admin/blocks`: blocks that end on or after `from_date` (default today). | - | api.v1.admin_blocks |

#### `services/blocks_preemption.py`

Block preemption: a block takes the whole court, so every overlapping booking is cancelled (#58).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `PreemptionResult` (class) | What `preempt` did, for the caller's `BLOCK_*` audit entry and API response. | - | services.blocks |
| `BlockSpan` (class) | One block row's court and `[start_time, end_time)`; `id` is `None` for a row the preview plans but has not written. | - | services.blocks, services.staff_home |
| `lock_venues` | Lock the courts `FOR UPDATE` in ascending id order (ADR-008). | - | services.blocks |
| `find_affected_bookings` | `CONFIRMED` bookings on the courts overlapping any interval that end after `now`. | ValueError | services.blocks |
| `blocks_overlapping` | The block rows on `venue_ids` overlapping any interval, earliest start first. | - | services.blocks |
| `bookings_under_blocks` | Each candidate a block covers on its own court, with that block's id; others are dropped. | - | services.blocks |
| `preempt` | Cancel every booking under this save's block rows and queue one email per student. | - | services.blocks |
| `students_notified_by_block` | Distinct students whose bookings each block cancelled (and emailed), 0 if none. | - | services.blocks |
| `students_notified_by_block_groups` | For each group of block rows, the distinct students their bookings' blocks cancelled. | - | services.staff_home |

#### `services/booking_history.py`

Booking History for staff: list, filters and CSV / Excel export (#70, api-design.md).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `escape_cell` | Re-exported from `services.spreadsheets`. | - | - |
| `outcome_of` | What happened to the booking, as of `now`. | - | - |
| `build_filters` | Validate and normalise the query. No dates at all means the last 30 days (IST). | VALIDATION_ERROR | api.v1.admin_bookings |
| `list_history` | One page of History, newest start first; `user_summary` when `user_id` is filtered. | - | api.v1.admin_bookings |
| `count_for_export` | The number of rows an export would hold; `422` above `MAX_EXPORT_ROWS`. | VALIDATION_ERROR | api.v1.admin_bookings |
| `export_filename` | `ahmedabad-university-sports-history_<from>_<to>.<ext>` (see `spreadsheets.export_filename`). | - | api.v1.admin_bookings |
| `status_words` | The "Status" cell in words: `Confirmed`, `Cancelled by student`, `Cancelled by office`, and `Cancelled by staff member` for a staff member's own booking they cancelled (ADR-017). | - | - |
| `booked_by` | The "Booked by" cell: `Staff` or `Student`. | - | - |
| `csv_chunks` | The CSV file (UTF-8 with a BOM) in chunks of up to ~500 rows, header first. | - | api.v1.admin_bookings |
| `xlsx_file` | The workbook (bold frozen header, column widths, auto-filter, IST date and time cells, quote-prefixed text cells), rewound for reading. | ClientGoneError | api.v1.admin_bookings |
| `read_chunks` | Re-exported from `services.spreadsheets`. | - | api.v1.admin_bookings |
| `log_export` | `history.exported`: who, which filters, how many rows. | - | api.v1.admin_bookings |

#### `services/booking_overrides.py`

Staff override of one booking (booking-engine.md §4): cancel with a reason (#57).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `override_booking` | Apply `action` to one booking for `actor` (`MANAGE_BOOKINGS`), commit, return it. | - | api.v1.admin_bookings |
| `cancel_reason` | The reason as stored and emailed: cleaned like a reject reason (`clean_reason`: control and direction characters out, runs of line breaks one space, invisible ends trimmed), then at least 5 characters the student can see and... | INVALID_OVERRIDE | - |

#### `services/bookings.py`

`POST /bookings`: book exactly one spot in one slot (booking-engine.md section 2; #51).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `book_spot` | Book one spot for `student` in `[start, end)` on `venue_id` and commit. | ALREADY_BOOKED_THIS_SLOT, INVALID_WINDOW, NOT_FOUND, QUOTA_EXCEEDED, SLOT_FULL, SLOT_UNAVAILABLE, TERMS_NOT_ACCEPTED, UNAUTHENTICATED, mapped | api.v1.bookings, e2e_fixtures, services.manual_booking |
| `cancel_student_bookings` | Cancel `user`'s `CONFIRMED` bookings that end after `after` and return them. | - | services.admin_users, services.id_photos, services.staff, services.verification_expiry |
| `cancel_own_booking` | `POST /bookings/{id}/cancel`: a student cancels their own spot (commits). A repeat of their own cancel answers the same `200` and writes nothing (`booking.cancel_repeated` in the log). | BOOKING_ALREADY_CANCELLED, CANCELLATION_WINDOW_CLOSED, FEATURE_DISABLED, NOT_FOUND | api.v1.bookings |

#### `services/bootstrap.py`

Super admin bootstrap helpers: the startup warning and the break-glass grant (#29).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `InvalidAuEmailError` (class, ValueError) | The address is not an `@ahduni.edu.in` email. | - | cli |
| `GrantOutcome` (class, StrEnum) | What `grant_super_admin` did to the `users` table. | - | cli |
| `GrantResult` (class) | Outcome of a grant: the row, what happened, and the changed fields before and after. | - | - |
| `warn_if_no_super_admin` | Log a WARNING and return True when there is no Super admin and no bootstrap list. | - | main |
| `grant_super_admin` | Make `email` a Super admin (break-glass), audit it, and commit. | InvalidAuEmailError | cli |

#### `services/cancellation.py`

When a student may cancel their own spot (business-rules.md Rule 6; booking-engine.md §2).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SelfCancelWindow` (class, NamedTuple) | Result of self_cancel_window: cancel_until, undo_until and can_cancel. | - | - |
| `self_cancel_window` | `cancel_until`, `undo_until` and `can_cancel` of `booking` at `now` (IST). | - | services.bookings, services.my_bookings |

#### `services/court_plan.py`

How many whole courts a sport has: the arithmetic of Sports & courts (ADR-014, 18 Dec 2026).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `CourtRef` (class) | What the plan needs of a court row. | - | services.sports_admin |
| `CourtPlan` (class) | What to do: reopen these court ids, retire these, create courts with these names. | - | services.sports_admin |
| `court_number` | The number a court is ordered by: its trailing digits, `0` for a name without any. | - | services.sports_admin |
| `plan_court_count` | The changes that leave `target` of `courts` (a sport's courts, open or retired) open. | ValueError | services.sports_admin |
| `court_names_phrase` | Court names for a sentence, in order: "Court 3", "Court 3 and Court 4", and so on. | - | services.email.templates, services.sports_admin |

#### `services/email/formatting.py`

Wording helpers shared by every email (#76): dates, slots in IST and the greeting.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `format_date` | `30 June 2027`: the long form, for the approved email. | - | services.email.templates |
| `format_short_date` | `31 Dec 2026`: the short form the reminder and cancellation emails use (#77). | - | services.email.templates |
| `format_day` | Format a date as `Fri 11 Dec`. | - | services.email.templates |
| `format_time` | `5:00 PM`: 12-hour clock of `dt` as given (convert to IST first). | - | services.email.templates |
| `format_slot` | `Fri 11 Dec, 5:00-6:00 PM` (an en dash) in IST; both meridiems across noon or midnight. | - | services.email.templates |
| `one_line` | Drop control characters (NUL, escape ...) and direction controls (U+202A to U+202E, U+2066 to U+2069; joiners kept, 25 Dec 2026), collapse every run of whitespace (line breaks included) to one space and trim, so a value is one line of printable text. | - | services.email.payloads, services.email.templates |
| `first_name` | The first word of `full_name` for "Hi …,", or `there` when nothing visible is left. | - | services.email.templates |

#### `services/email/layout.py`

The shared email layout (#76): every email is built here, so all of them look and close alike.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `link` | `APP_BASE_URL` + `path` (`path` starts with `/`). | - | services.email.templates |
| `footer_lines` | Who sent the email and whether a reply reaches anyone (F6). | - | - |
| `compose` | Build both parts of an email from `paragraphs` and one `(label, url)` button. | - | services.email.templates |

#### `services/email/payloads.py`

Typed payloads of the four emails; `enqueue_email` and the renderers validate with these.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `VerificationExpiringPayload` (class, BaseModel) | Typed payload of VERIFICATION_EXPIRING: greeting name, last day, days left and renewal months. | - | repositories.email_outbox, services.email.templates |
| `CancelledBookingItem` (class, BaseModel) | One booking line inside a cancellation email. | - | services.email.templates |
| `BookingCancelledByAdminPayload` (class, BaseModel) | Typed payload of BOOKING_CANCELLED_BY_ADMIN: the cancelled bookings, the reason and the cause. | - | repositories.email_outbox, services.email.templates |
| `VerificationApprovedPayload` (class, BaseModel) | `VERIFICATION_APPROVED` (#39, #41): the greeting and the date access lasts until. | - | repositories.email_outbox, services.email.templates |
| `VerificationRevokedPayload` (class, BaseModel) | `VERIFICATION_REVOKED`: ID photos rejected (`id_rejected`, #40) or access stopped (`access_revoked`, #42). | - | repositories.email_outbox, services.email.templates |

#### `services/email/preview.py`

Render a sample email for review: `python -m app.services.email.preview` (#76, decision F7).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `sample_payload` | A fixed, made-up payload of `template` in the shape its producer stores. | - | - |
| `main` | Write the sample; argparse exits with 2 on bad arguments. | - | - |

#### `services/email/render.py`

Renderer registry: `render(template, payload) -> RenderedEmail`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `InlineImage` (class) | An image referenced from the HTML body as `cid:<content_id>`. | - | - |
| `RenderedEmail` (class) | A ready-to-send message body (the sender adds the headers and the recipient). | - | cli, services.email.layout, services.email.preview, services.email.sender (+2) |
| `EmailRenderError` (class, Exception) | The payload is invalid for the template or the template cannot be rendered. | - | services.email.templates, worker.outbox |
| `UnknownTemplateError` (class, EmailRenderError) | No renderer is registered for the template. | - | - |
| `register_renderer` | Decorator: register `renderer` for `template` (one renderer per template). | ValueError | services.email.templates |
| `is_registered` | Whether a renderer exists for `template`. | - | - |
| `render` | Render `template` with `payload`; raises `EmailRenderError` (permanent failure). | UnknownTemplateError | cli, services.email.layout, services.email.preview, services.email.sender (+3) |

#### `services/email/sender.py`

The sender protocol the outbox worker calls, its typed errors and a console sender.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `EmailSendError` (class, Exception) | Base class of the errors a sender raises. | - | cli, services.email.smtp, worker.outbox |
| `TemporaryEmailError` (class, EmailSendError) | Worth retrying later (connection error, timeout, SMTP 4xx). | - | services.email.smtp, worker.outbox |
| `PermanentEmailError` (class, EmailSendError) | Retrying cannot help (SMTP 5xx such as an unknown recipient). | - | services.email.smtp, worker.outbox |
| `QuotaExceededError` (class, EmailSendError) | The mailbox's sending limit was reached; not an attempt, the worker pauses. | - | worker.outbox |
| `SmtpAuthError` (class, EmailSendError) | SMTP authentication failed or is required (530, 534, 535); not an attempt, the worker pauses. | - | services.email.smtp, worker.outbox |
| `EmailSender` (class, Protocol) | Delivers one rendered message. Returns once the server accepted it. | - | cli, services.email.smtp, worker.outbox, worker.runner (+1) |
| `EmailSender.send()` | Send `message` to `to_email` or raise an `EmailSendError` subclass. | - | - |
| `classify_smtp_reply` | Map an SMTP reply to the typed error the worker understands (for SMTP implementations). | - | services.email.smtp |
| `ConsoleEmailSender` (class) | Development stand-in: logs that a message was "sent" and delivers nothing. | - | - |
| `ConsoleEmailSender.send()` | Pretend to send. | - | - |

#### `services/email/smtp.py`

The SMTP `EmailSender` (#145): Mailpit in development, a temporary team Gmail mailbox for now.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SmtpSettings` (class) | Connection settings. `password` is hidden from `repr` so it cannot reach a log. | - | - |
| `SmtpSettings.from_config()` | Build the settings from the environment-backed `AppConfig`. | - | - |
| `is_plain_address` | Whether `address` is exactly one bare `local@domain` address. | - | cli |
| `build_message` | Assemble the MIME message (`EmailMessage` refuses header values with line breaks). | - | - |
| `SmtpEmailSender` (class) | Delivers one message over SMTP, mapping failures to the worker's typed errors. | - | - |
| `SmtpEmailSender.send()` | Send `message` to `to_email` or raise an `EmailSendError` subclass. | PermanentEmailError | - |
| `build_smtp_sender` | The SMTP sender for the current environment (Mailpit by default, Gmail when configured). | - | cli, main, worker.runner |

#### `services/email/templates.py`

Renderers for the ID decision (#76), access-expiring and booking-cancelled (#77) emails.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `render_verification_expiring` | Render the 'your access is ending' email (registered for VERIFICATION_EXPIRING). | - | - |
| `render_booking_cancelled_by_admin` | Render the cancellation email listing the bookings and the reason (registered for BOOKING_CANCELLED_BY_ADMIN). | - | - |
| `render_verification_approved` | Render the 'You can now book' email (registered for VERIFICATION_APPROVED). | - | - |
| `render_verification_revoked` | ID photos rejected or access stopped; new photos in the app or a visit to the office (H16). | - | - |

#### `services/email_outbox_admin.py`

Email problems for Super admins and ops: summary, list and retry (#81, ADR-005).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `summarize_error` | A plain sentence for a stored `last_error`; `None` when there was no error. | - | - |
| `day_start` | Midnight IST at the start of `day`. | - | - |
| `get_summary` | Queue numbers plus the latest run of each daily job. | - | api.v1.admin_email_outbox, worker.outbox_cli |
| `list_emails` | One page, newest first. Dates are inclusive IST days of `created_at` (`422` if reversed). | VALIDATION_ERROR | api.v1.admin_email_outbox, worker.outbox_cli |
| `retry_email` | Put a `FAILED` email back to `PENDING` (attempts 0, due now) and audit it. | NOT_FOUND | api.v1.admin_email_outbox, worker.outbox_cli |
| `retry_failed` | Retry every `FAILED` email created on or after `since` (IST); the number retried. | - | worker.outbox_cli |

#### `services/expiry_reminders.py`

Queue the "your access is ending" email once per `verified_until` (#80; business-rules Rule 5).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `queue_expiry_reminders` | Queue one `VERIFICATION_EXPIRING` email per due student and stamp them. | - | worker.jobs |

#### `services/id_card_images.py`

Validate and re-encode one uploaded ID card photo (ADR-006; security.md "ID card photos"). Since 23 Dec 2026 it also refuses a photo under 400 px on its short side (`MIN_SHORT_SIDE_PIXELS`, read from the header before decoding) and an incomplete file (`_jpeg_is_complete` walks a JPEG's segments to its `FF D9` end, skipping an EXIF thumbnail and allowing data after the end; `_png_is_complete` checks every PNG chunk's CRC up to `IEND`), and every `INVALID_ID_CARD_FILE` it raises carries `details={"side": "front" | "back"}`. Since 25 Dec 2026 (S-01) it keeps a decode within a 1 GiB instance: `MAX_IMAGE_PIXELS` (50 MP) applies only to a photo laid out the way cameras write it (`_camera_layout`: a one-scan baseline JPEG, or a 4:2:0 or grey HEIC of at most 10 bits, without transparency) and `MAX_LOSSLESS_PIXELS` (16 MP) to everything else (PNG, WebP, transparent photos, progressive JPEGs, other HEICs; IDPHOTO-1, -11), both read from the header; `_jpeg_layout` walks a JPEG's markers once before Pillow does and refuses over `MAX_JPEG_SCANS` scans, `MAX_JPEG_MARKERS` markers, `MAX_JPEG_SKIPPED_BYTES` of junk, or a scan with less data than its blocks need (IDPHOTO-0, -12); every file's structure is walked before Pillow opens it (`_structure_is_sound`, round 2 of the review, 25 Dec 2026), so a JPEG the walk cannot follow to its end (a segment length under 2 or past the end, a second frame header: b-1; since round 3, 26 Dec 2026, also a marker that libjpeg and Pillow do not both read the way the walk does (`_JPEG_MARKERS_WITH_LENGTH`, `_JPEG_MARKERS_WITHOUT_LENGTH`: Pillow reads JPG and JPGn without a length), a frame other than SOF0, SOF1 or SOF2 (`_JPEG_FRAMES`: arithmetic-coded frames have no least data per block), a scan naming a component the frame lacks, or a component in no scan; the frame's components are kept by position and a scan's ids matched to them exactly as libjpeg-turbo's `get_sos` does (`_scan_positions`; since round 4, 26 Dec 2026, the i-th id to the first component of that id at position i or later, a component named twice refused), so a CMYK file whose K reuses an id is accepted and only a first scan covering every component gets the camera cap: b-2), a PNG with over `MAX_PNG_CHUNKS` (10,000) chunks, more than `MAX_PNG_ICC_PROFILES` (1) `iCCP` colour profile (round 3: Pillow inflates each) or a cut chunk or wrong CRC, and a HEIC with over `MAX_HEIF_BOXES` (1000) top-level boxes before `meta` and `mdat` or a box past the end (b-5) are refused without Pillow reading them, and once the frame has passed the pixel cap a JPEG whose scans together decode over `MAX_JPEG_SCAN_BLOCKS` (10 million) blocks is refused before decoding (libjpeg's own progressive script needs at most 6 million); only the image the checks saw is decoded (a HEIC's primary, IDPHOTO-2); a big JPEG is decoded at reduced size (`_draft_size`); a JPEG or HEIC in L, RGB or CMYK is shrunk before it is flattened, any other photo (transparency, a palette, 16 bits) is flattened at full size and then shrunk, and every photo is turned upright after that (`_small_rgb`, `_upright_method`; IDPHOTO-15); an embedded colour profile converts the colours to sRGB only when it is at most `MAX_ICC_PROFILE_BYTES` (2 MiB) and has no `D2Bx`/`B2Dx` tag or multiProcessElements data (`_icc_profile_is_cheap`, round 4) and every table in it holds what its header declares (`_icc_tag_holds_what_it_declares`, round 5), and is otherwise ignored, never refused (a PNG profile Pillow would refuse the PNG for, past 1 MiB or of an unknown compression, is taken out first: `_png_without_unusable_profile`), and it converts only the shrunk photo (`_in_srgb`); and decoding runs one at a time per process (`MAX_CONCURRENT_DECODES`), an upload waiting over `DECODE_WAIT_SECONDS` for it getting `503 SERVICE_UNAVAILABLE` (IDPHOTO-0). The measured peaks are in the module docstring.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `configure_pillow` | Set the decompression-bomb limit and register the HEIC/HEIF opener (idempotent). | - | - |
| `check_image_support` | Startup assertion: WebP encoding works and the HEIF opener is registered. | RuntimeError | main |
| `ProcessedImage` (class) | A re-encoded photo: the WebP bytes and what to log (never the content). | - | - |
| `sniff_format` | The image type from the leading magic bytes, or `None` if it is none of the four. | - | - |
| `process_id_card` | Validate `data` and return it re-encoded as a clean WebP (see the module docstring). | _invalid | - |
| `process_id_card_async` | `process_id_card` in a worker thread, one at a time per process (S-01); waits at most `DECODE_WAIT_SECONDS` for the slot. | _invalid, SERVICE_UNAVAILABLE | services.onboarding |

#### `services/id_photos.py`

Open a student's stored ID photo for a staff member (#36) and delete them on request (#44).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `open_student_photo` | Open the photo for reading (the caller closes it) and log who looked at it. | NOT_FOUND | api.v1.admin_id_photos |
| `delete_student_photos` | Permanently delete a student's ID photos on request (#44, `DELETE_ID_PHOTOS`). | NOT_FOUND, integrity errors mapped by `db.errors` | api.v1.admin_id_photos |

#### `services/manual_booking.py`

`POST /admin/bookings/manual`: staff book one spot for a student (booking-engine.md §3; #284).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `manual_book` | Book one spot for the student `user_id` on behalf of `actor` (`MANAGE_BOOKINGS`). | ACCOUNT_UNVERIFIED, NOT_FOUND | api.v1.admin_bookings |

#### `services/me.py`

Build the `GET /me` body, which `POST /auth/google` (#24) and `POST /me/terms` also return.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `build_me_settings` | The `settings` object of `GET /me`, from the row loaded for this request. | - | - |
| `build_me_response` | The signed-in user's own profile, routing state, permissions and settings. | - | api.v1.auth, api.v1.me, schemas.me |

#### `services/my_bookings.py`

`GET /me/bookings` and `GET /me/quota/today` (api-design.md; booking-engine.md §2 step 7).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_my_bookings` | The caller's own `upcoming` and `past` bookings and the server clock. | - | api.v1.me_bookings |
| `get_quota_today` | Used / limit / remaining for `day` (default today IST); `400 INVALID_WINDOW` outside `[today, today + advance_booking_days]`. | INVALID_WINDOW | api.v1.me_bookings |

#### `services/notifications.py`

The builders of the emails staff decisions send: one payload shape per email.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `CancellationCause` (class, StrEnum) | `cause` in the payload: #77 words the email from it (e.g. whether the quota line shows). | - | services.admin_users, services.blocks_preemption, services.booking_overrides, services.email.payloads (+5) |
| `enqueue_booking_cancelled` | Queue one email to `student` listing `bookings` by start time; nothing when empty. | ValueError | services.admin_users, services.blocks_preemption, services.booking_overrides, services.email.payloads (+3) |
| `enqueue_verification_approved` | Queue the "You can now book" email for `student`, who can book until `verified_until`. | - | e2e_fixtures, services.admin_users, services.email.payloads |
| `enqueue_verification_revoked` | Queue the "ID photos not accepted" (`id_rejected`) or "access stopped" (`access_revoked`) email for `student`. | - | services.admin_users, services.email.payloads |

#### `services/onboarding.py`

`POST /me/onboarding`: the storage consent and the two ID card photos (#35), and `POST /me/terms`: accepting the terms and conditions before sending them.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `InvalidOnboardingError` (class, ApiError) | `400 INVALID_ONBOARDING` with a message that is safe to show the person. | - | - |
| `accept_terms` | `POST /me/terms`: record that the user accepted `version` of the terms (ADR-014) and `privacy_version` of the privacy notice (22 Dec 2026). Either one stale is `400` (`TERMS_CHANGED_MESSAGE`, `PRIVACY_CHANGED_MESSAGE`); when something is owed it stamps both acceptances with the same time and writes one `TERMS_ACCEPTED` row holding both versions; a repeat writes nothing. | FORBIDDEN_ROLE, UNAUTHENTICATED, InvalidOnboardingError | api.v1.me |
| `submit_onboarding` | `POST /me/onboarding`: check, re-encode and store both photos, queue the ID check. Since 25 Dec 2026 it ends the read transaction (`commit`, nothing written; a `rollback` would expire the `system_settings` row the route reads afterwards) before the photos wait for and use the decode slot, so no pooled connection is held and Postgres' 30 s `idle_in_transaction_session_timeout` cannot end it; under the row lock it re-reads the student and the current terms and privacy notice. | UNAUTHENTICATED, InvalidOnboardingError, TERMS_NOT_ACCEPTED | api.v1.me |

#### `services/personal_data_retention.py`

Delete a student's personal data 6 months after their access ended (ADR-011, #151, G28/G29).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `FileOutcome` (class, StrEnum) | What happened to one photo file: deleted, missing or failed. | - | - |
| `purge_expired_personal_data` | Delete the personal data of every student due on `today`; commits once per batch. | - | worker.jobs |

#### `services/quota.py`

Daily quota rules shared by `GET /slots`, `POST /bookings` and `GET /me/quota/today`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `effective_daily_quota` | The sport's `daily_quota_override` if set, else `default_daily_quota`. | - | services.my_bookings |
| `load_day_usage` | The user's quota-using (`CONFIRMED`) bookings on one IST date. | - | services.my_bookings, services.slot_grid |
| `blocker_for_usage` | Why `user` cannot book another spot on `venue` that day, or `None`. | - | services.slot_grid |
| `quota_blocker` | `blocker_for_usage` after loading the user's bookings for `day` (one query). | - | services.bookings, services.slot_grid |

#### `services/roster.py`

Staff rosters: who is playing in each slot of a court (#55); reused by the Today board (#63).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `initials_for` | Avatar initials: first letter of the first and of the last word of `full_name`. | - | - |
| `build_rosters_for_courts` | `build_rosters` for courts the caller has already loaded, without the courts query. | - | services.today_board |
| `build_rosters` | Every slot of the courts `venue_ids` on the IST date `day`, with players. | - | - |
| `get_roster` | `GET /admin/bookings/roster`: the roster of the slot of `venue_id` starting at `start`. | NOT_FOUND | api.v1.admin_bookings |

#### `services/settings_rules.py`

Validation of `system_settings` values shared by every writer of the row (#45, #69).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `IntRule` (class) | A whole-number setting: `low..high` (inclusive), in steps of `step` or one of `choices`; `nullable` settings may also be `None`. | - | - |
| `IntRule.allows()` | Whether `value` is a valid stored value (`True`/`False` are not numbers). | - | - |
| `minutes_words` | Words for a number of minutes, such as `1 minute` or `50 minutes`. | - | - |
| `slot_longer_than_hours_message` | `field_errors["slot_duration_mins"]` when one booking would not fit in the hours. | - | - |
| `walk_in_not_shorter_message` | `field_errors["walk_in_cutoff_mins"]` when the cutoff is not shorter than a booking. | - | - |
| `invalid_settings` | `400 INVALID_SETTINGS` with `details.field_errors`; the message joins the sentences. | INVALID_SETTINGS | - |
| `ParsedPatch` (class) | A `PATCH /admin/settings` body split into what parsed and what did not. | - | - |
| `parse_settings_patch` | Split a `PATCH /admin/settings` body into stored Python values and type errors. | - | schemas.admin_settings, services.admin_settings |
| `parse_based_on` | `based_on_updated_at` as an aware `datetime` (`None` when absent or `null`); anything but an ISO 8601 date-time with an offset raises (becomes `field_errors.based_on_updated_at`). | ValueError | services.admin_settings |
| `minutes_open` | Minutes from `opening` to `closing` on one day (negative when closing is earlier). | - | - |
| `settings_errors` | Check a complete set of settings (every key of `EDITABLE_SETTINGS`); `{}` when valid. | KeyError | - |
| `validate_patch` | Raise one `400 INVALID_SETTINGS` with every problem of a `PATCH`, or return. | invalid_settings | services.admin_settings |

#### `services/slot_grid.py`

`GET /sports` and `GET /slots`: the student availability grid (booking-engine.md section 1).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `slot_state` | The first rule that applies, in booking-engine.md section 1 order. | - | - |
| `build_venue_slots` | Slots of one court with counts and the caller's own state. | - | - |
| `list_sports` | Active sports by name with their active courts. | - | api.v1.slots |
| `get_slot_grid` | The availability grid of one active sport for `day` (default: today in IST). | NOT_FOUND | api.v1.slots |

#### `services/slots.py`

Slot generation: a court's time windows for one date, computed on the fly, never stored.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SettingsSnapshot` (class) | The `system_settings` values slot generation reads, loaded once per request. | - | services.bookings, services.roster, services.slot_grid, services.staff_home |
| `SettingsSnapshot.from_row()` | Copy the slot-related values out of the `system_settings` row. | - | - |
| `Window` (class) | One slot-length window `[start, end)` in IST, before blocks are subtracted. | - | - |
| `Segment` (class) | A bookable or blocked `[start, end)` piece of one window, in IST. | - | services.roster, services.slot_grid, services.staff_home |
| `BlockSpan` (class) | One `admin_blocks` row reduced to what the generator needs; times are made IST. | - | services.bookings, services.roster, services.slot_grid, services.staff_home |
| `effective_slot_mins` | The sport's `slot_duration_override` if set, else `slot_duration_mins`. | - | - |
| `effective_slot_mins_for` | Same as `effective_slot_mins` for a plain override value (`None` = use the setting). | ValueError | - |
| `generate_windows` | Partition `[opening_time, closing_time)` of `day` into windows from the opening time. | ValueError | - |
| `resolve_segments` | Subtract one court's blocks from each window; segments come out in time order. | - | - |
| `build_day_segments` | Windows of `day` with the court's blocks applied (for GET /slots and POST /bookings). | - | services.bookings, services.roster, services.slot_grid, services.staff_home |
| `find_bookable_segment` | The bookable segment exactly equal to `[start, end)`, else `None`. | ValueError | services.bookings |
| `is_past` | Rule 3: a segment is over once fewer than `walk_in_cutoff_mins` remain before its end. | ValueError | services.bookings, services.roster, services.slot_grid, services.staff_home |
| `count_bookable` | Number of bookable segments (`total_sport_slots` for one court). | - | - |
| `spots_offered` | Bookable segments times the court's capacity (`total_sport_spots` for one court). | ValueError | - |

#### `services/sports_admin.py`

Sports & courts: the Super admin adds sports and sets how many whole courts each has.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `list_admin_sports` | Every sport, open or closed, by name: its open courts and its upcoming bookings. | - | api.v1.admin_sports |
| `create_sport` | Add an open sport with `court_count` whole courts, all in one transaction. | - | api.v1.admin_sports, seed.courts |
| `update_sport` | Rename a sport, set its number of courts, close or reopen it. Every `SPORT_UPDATED` row stores the sport's name in `details.sport_name`. | NOT_FOUND | api.v1.admin_sports |

#### `services/spreadsheets.py`

What the staff spreadsheet downloads share: History (#70) and the Activity log.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `escape_cell` | `value` with a leading `'` when a spreadsheet could read it as a formula. | - | services.activity_export, services.booking_history |
| `without_illegal_characters` | `value` without the control characters XML cannot hold (tab, LF and CR stay). | - | services.activity_export |
| `xlsx_text` | Text an Excel cell can hold: control characters dropped; `None` when nothing is left (no guard apostrophe). | - | services.spreadsheets |
| `text_cell` | An Excel text cell holding the text as written: forced to text (never a formula), "quote prefix" on a formula-like start; `None` when empty. | - | services.activity_export, services.booking_history |
| `set_column_widths` | Size each column for its values (Excel prints `####` in a date cell narrower than the value); from main #344. | - | services.activity_export, services.booking_history |
| `bold_header` | The header row as bold cells, appended first. | - | services.activity_export, services.booking_history |
| `export_filename` | `ahmedabad-university-sports-<kind>_<from>_<to>.<ext>`, or `from-<date>`, `until-<date>`, `all-dates` for an open range. | - | services.activity_export, services.booking_history |
| `naive_ist` | IST wall-clock time without a zone: what an Excel date-time cell holds. | - | services.activity_export, services.booking_history |
| `attachment` | The `Content-Disposition` value of a download. | - | api.v1.admin_audit_logs, api.v1.admin_bookings |
| `off_the_loop` | `job(batch)` in a worker thread, one at a time; the batch is plain data, never the session or ORM objects. | - | services.activity_export, services.booking_history |
| `stop_if_gone` | Gives up a file that is still being built once the client has disconnected. | ClientGoneError | services.activity_export, services.booking_history |
| `discarded_on_error` | Removes a write-only workbook's temporary sheet files if it is given up before saving. | - | services.activity_export, services.booking_history |
| `ClientGoneError` | The client left while its file was being built; the route answers with the unread status `499`. | - | api.v1.admin_audit_logs, api.v1.admin_bookings, services.activity_export, services.booking_history |
| `saved_workbook` | A workbook saved to a spooled temporary file in a worker thread, rewound for reading. | - | services.activity_export, services.booking_history |
| `read_chunks` | Stream a temporary file in 64 KiB pieces, then close it. | - | api.v1.admin_audit_logs, services.booking_history |

#### `services/staff.py`

Staff & roles management: list, add by AU email, change role, remove (#68).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `signed_in_super_admin_count` | Count Super admins in `users` who have signed in at least once. | - | - |
| `build_staff_member` | Map a staff `User` row to the Staff & roles response item. | - | - |
| `list_staff` | Return every staff member, Super admins then Admins, then name/email, each with the number of their `CONFIRMED` bookings that have not ended (`upcoming_bookings_count`). | - | api.v1.admin_staff |
| `add_staff` | Add a pre-created staff account or promote an existing student in one transaction. | ALREADY_STAFF, DOMAIN_RESTRICTED | api.v1.admin_staff |
| `change_staff_role` | Change a staff member's role; no-op without audit if already at `role`. | DOMAIN_RESTRICTED, NOT_FOUND | api.v1.admin_staff |
| `remove_staff` | Remove staff access: delete an unused unreferenced invite, else demote to pending student. | NOT_FOUND | api.v1.admin_staff |

#### `services/staff_home.py`

`GET /admin/home`: the task-first staff Home (#62; api-design.md "Home & Numbers").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `CourtDay` (class) | One active court of an active sport with today's segments and `CONFIRMED` bookings. | - | - |
| `CourtDay.booked_count()` | `CONFIRMED` bookings overlapping the segment (half-open), as `GET /slots` counts. | - | - |
| `build_court_days` | Today's segments and bookings for each court, in the order of `courts`. | - | - |
| `starting_soon` | The earliest open slot start strictly after `now` today, across every court. | - | - |
| `free_times_today` | `free_times_today`: the open (not blocked) slots of the active courts today that are not past (Rule 3: still bookable while `walk_in_cutoff_mins` remain) and have no booking. | - | - |
| `group_upcoming_blocks` | Rows with the same `block_date`, start, end and reason become one item (a block saved on several courts), in the order of their first row (the repository orders by start). | - | - |
| `upcoming_block_item` | One `upcoming_blocks` item from a group of rows. | - | - |
| `access_ending_last_day` | `today + expiry_reminder_days`, capped at the last representable date. | - | - |
| `get_staff_home` | The staff Home for a caller holding `permissions` (`permissions_for(user)`). | - | api.v1.admin_home |

#### `services/terms.py`

The terms and conditions students accept before they send ID photos, at every renewal (#150). The built-in text (`TERMS_RULES`, version `TERMS_VERSION` = `2026-12-21`) is 13 rules rewritten on 21 Dec 2026 to follow the Sports Handbook 2026-27: eligibility, ID card, one-hour bookings, attire and footwear, food and intoxicants, conduct, care of equipment and booking records, belongings, closures and wet courts. A new version makes everyone accept again; `frontend/src/mocks/terms.ts` must hold the same text. Since 22 Dec 2026 the same step also covers the privacy notice: `agreement_due` adds "the privacy notice agreed to is not the current one" to the terms rule, so a new notice asks everyone again too, while the desk (`terms_accepted_for_approval`) still needs only an agreement to the rules on file.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Terms` (class) | One version of the terms: what `GET /terms` serves and what a student accepts. | - | services.admin_terms |
| `current_terms` | The built-in first version, current until a Super admin publishes one (R3). | - | services.admin_terms |
| `load_current_terms` | The version students accept now: the latest published one, else the built-in text. | - | api.v1.terms, services.bookings, services.me, services.onboarding |
| `load_current_privacy_version` | The privacy notice version everyone agrees to now: the latest `privacy_versions` row, else `built-in` (22 Dec 2026). | - | services.bookings, services.me, services.onboarding |
| `privacy_current` | `user` has agreed to `version` (the current one) of the privacy notice. | - | services.bookings |
| `agreement_due` | Whether the user must agree on `/terms` before photos or booking: the terms are due (`terms_acceptance_due`) or the privacy notice agreed to is not the current one, whatever the status (`GET /me` `terms.must_accept`). | - | services.me, services.onboarding |
| `terms_current` | `user` has accepted `version` (the current one): what booking and approval need. | - | services.bookings |
| `last_application_event` | The latest of the last upload, approval, rejection and end of access. | - | - |
| `terms_acceptance_due` | Whether the student must accept `version` (the current one) before they send photos. | - | services.terms (`agreement_due`) |
| `terms_accepted_for_approval` | Whether `user` has an agreement to the rules on file, which is all the desk needs. | - | api.v1.admin_users, services.admin_users |

#### `services/today_board.py`

The staff Today board: `GET /admin/bookings/today` (#63, api-design.md "Today & Bookings").

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `get_today_board` | The Today board for `day` (default: today in IST), optionally for one sport. | NOT_FOUND, VALIDATION_ERROR | api.v1.admin_bookings |

#### `services/verification.py`

Student verification rules in one place (business-rules.md Rule 5; ADR-002, ADR-003, ADR-012).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `is_allowed_transition` | Whether `current -> target` is in `TRANSITIONS`. | - | - |
| `assert_transition` | Raise `409 INVALID_STATUS_TRANSITION` unless `current -> target` is allowed. | INVALID_STATUS_TRANSITION | services.admin_users, services.onboarding |
| `onboarding_complete` | The storage consent and both ID photos are stored (no programme or year since 0025). | - | repositories.users, schemas.me, services.admin_users, services.manual_booking (+2) |
| `effective_status` | The status `user` has on `today` (default: today in IST). | - | repositories.users, services.admin_users, services.id_photos, services.manual_booking (+3) |
| `rejection_message` | The text the student reads on "Photos not accepted": the stored message, else a default. | - | services.admin_users, services.me |
| `assert_verified_student` | Raise `403 ACCOUNT_UNVERIFIED` unless `user` is a student who may book today. | ACCOUNT_UNVERIFIED, _unverified | auth.verified, services.bookings |
| `assert_can_book` | Raise `403 ACCOUNT_UNVERIFIED` unless `user` may book a slot on `booking_date`. | ACCOUNT_UNVERIFIED, FORBIDDEN_ROLE | auth.verified, services.bookings, services.manual_booking |
| `may_book` | `GET /me` `can_book`: whether `user` may book courts for themselves today. | - | services.me |
| `VerifiedUntilProposal` (class, NamedTuple) | The `verified_until` an approval with no typed date stores, and where it comes from. | - | services.admin_users |
| `ResolvedVerifiedUntil` (class, NamedTuple) | The date an approval stores and where it came from (`validity_months` \| `manual`). | - | services.admin_users |
| `add_months` | `start` plus `months` calendar months, clamped to the month's last day. | - | services.personal_data_retention |
| `compute_verified_until` | The `verified_until` an approval on `today` (IST) gets by default (ADR-012; #46, #148). | - | services.admin_users |
| `resolve_verified_until` | The date to store: the approver's `requested` date, else the computed `proposal`. | VERIFICATION_EXPIRY_REQUIRED | services.admin_users |
| `set_verified_until` | Set `user.verified_until`; clear `expiry_reminder_sent_at` if the date changes (#80). | - | e2e_fixtures, services.admin_users, services.bootstrap, services.id_photos (+1) |

#### `services/verification_expiry.py`

The nightly expiry sweep (#79; business-rules.md Rule 5, ADR-003, booking-engine.md §6).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `ExpiryStats` (class) | Counts the expiry sweep reports: expired_users and cancelled_bookings. | - | - |
| `access_end` | Midnight IST after `verified_until`, when access ends. | - | - |
| `run_expiry_sweep` | Expire and cancel as described in the module docstring; idempotent. | - | worker.expire_verifications |

### `app/storage/`
The private ID card photo folder. `id_cards.py` has the path rules (random name, `<2 hex>/<32 hex>.webp`) and read, write and delete helpers that refuse paths outside the folder and symlinks. `id_card_sweep.py` has the blocking helpers the orphan sweep uses.


#### `storage/id_card_sweep.py`

Blocking helpers for the ID card orphan sweep (#119); also reusable by a read-only check.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `StorageListing` (class) | What is on disk: candidates as `{relative path: mtime}`, unexpected relative paths and the two-character folders that were empty. | - | - |
| `list_storage` | List the photo folder: candidate files with their modification times, and anything unexpected. Raises `OSError` if the folder itself cannot be read. | - | worker.sweep_orphan_id_cards |
| `delete_if_still_old` | Delete `rel_path` if it is still a regular file (not a symlink) last modified before `cutoff` (epoch seconds). | ValueError | worker.sweep_orphan_id_cards |
| `remove_empty_folders` | Remove each named two-character folder if it is empty (best effort). | - | worker.sweep_orphan_id_cards |

#### `storage/id_cards.py`

Path rules for ID card photos on the private `ID_CARD_STORAGE_DIR` volume (ADR-006).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `new_relative_path` | Return a new random path for one photo, e.g. | - | seed.dev |
| `is_valid_relative_path` | True if `rel_path` has the stored format: relative, random name, WebP only. | - | services.activity_log, storage.id_card_sweep |
| `resolve` | Return the absolute file path for `rel_path` under `root`. | ValueError | seed.dev, services.id_photos, services.personal_data_retention, storage.id_card_sweep |
| `write_new_file` | Write `data` to a new file for `rel_path` under `root` and return its absolute path. | - | seed.dev |
| `ensure_storage_dir` | Startup check: `root` exists (created `0700` if missing) and this process can write it. | RuntimeError | main |
| `write_id_card` | Store `data` under a new random name below `root` and return its relative path. | - | e2e_fixtures, services.onboarding |
| `open_id_card` | Open the stored photo `rel_path` for reading (binary); the caller closes it. | - | services.id_photos |
| `read_id_card` | The bytes of the stored photo `rel_path`; raises as `open_id_card`. | - | - |
| `delete_id_card` | Best-effort delete of the stored photo; True if a file was removed, never raises. | - | services.id_photos, services.onboarding |
| `remove_empty_folder` | Remove the folder of `rel_path` if it is empty; never raises (a full folder is left). | - | services.id_photos |

### `app/worker/`
Background work: the email outbox loop (`outbox.py`), the daily job scheduler (`scheduler.py`), the job list (`jobs.py` and the two job modules), the one-pass runner for the tick route (`tick.py`), the long-running process (`runner.py`, `__main__.py`), its Docker health check (`healthcheck.py`) and the outbox command-line tool (`outbox_cli.py`).


#### `worker/expire_verifications.py`

Daily job `expire_verifications` (#79, 00:05 IST): the logic lives in `app/services/verification_expiry.py`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `expire_verifications` | Stats: `{"expired_users": n, "cancelled_bookings": n}`. | - | worker.jobs |

#### `worker/healthcheck.py`

Docker healthcheck for the worker (#78): `python -m app.worker.healthcheck`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `is_healthy` | True when `path` exists and was touched at most `MAX_AGE_SECONDS` ago. | - | - |
| `main` | Exit non-zero when the heartbeat is stale. | - | - |

#### `worker/jobs.py`

The daily job schedule (#78): every job the worker runs, in the order they run.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `purge_old_outbox_rows` | Delete `SENT` and `FAILED` outbox rows older than `EMAIL_OUTBOX_RETENTION_DAYS`. | - | - |
| `purge_personal_data` | ADR-011 (#151): delete the personal data of students whose access ended over 6 months ago. | - | - |
| `send_expiry_reminders` | Queue the access-expiring email for students whose ID check ends soon (#80). | - | - |
| `build_jobs` | Every daily job in run order (all times IST). | - | worker.runner, worker.tick |

#### `worker/outbox.py`

The email outbox loop (#74, ADR-005): claims due rows and sends them, at least once.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `OutboxSettings` (class) | Tuning knobs of the loop (`EMAIL_*` in `AppConfig`). | - | worker.runner, worker.tick |
| `OutboxSettings.from_config()` | Build the settings from the environment-backed `AppConfig`. | - | - |
| `backoff_seconds` | Delay before the next try after `attempts` failed attempts (1-based). | - | - |
| `send_budget` | How many emails may be sent now (never negative). | - | - |
| `has_send_room` | Whether one more email fits under the per-minute and the daily limit right now. | - | - |
| `format_last_error` | The text stored in `last_error`: class, SMTP code, then a redacted, truncated message. | - | - |
| `TickResult` (class) | What one tick did. `sleep_seconds` is how long to wait before the next one (0: now). | - | worker.tick |
| `OutboxWorker` (class) | Sends due `email_outbox` rows. Safe to run several instances against one database. | - | worker.runner, worker.tick |
| `OutboxWorker.run()` | Loop until the stop event is set; the email in flight always finishes first. | - | - |
| `OutboxWorker.tick()` | Send up to the current budget of due emails and say how long to wait afterwards. | - | - |

#### `worker/outbox_cli.py`

Ops CLI for email problems (#81): `docker compose exec worker python -m app.worker.outbox_cli`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `mask_email` | Hide most of an address for display: keep the first letter of the local part and the domain. | - | - |
| `run_list` | Print one line per email, with recipients masked unless asked. | - | - |
| `run_retry` | Retry one email and say what happened. | - | - |
| `run_retry_all` | Retry every `FAILED` email created on or after `since`. | - | - |
| `run_stats` | Print the queue numbers and the last run of each daily job. | - | - |
| `build_parser` | The argument parser for `python -m app.worker.outbox_cli`. | - | - |
| `main` | Run one command and return the process exit code. | - | - |

#### `worker/runner.py`

Wires the worker process: engine, sender, signal handling and the loops (#74).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `build_sender` | The SMTP sender (#145): Mailpit by default, the real mailbox when `SMTP_*` is set. | - | - |
| `install_signal_handlers` | Set `stop_event` on SIGTERM / SIGINT (`signal.signal` fallback where unsupported). | - | - |
| `run_worker` | Run the loops until `stop_event` is set; the email in flight finishes first. | - | - |
| `main` | Entry point: run the worker until SIGTERM or SIGINT. | - | worker.__main__ |

#### `worker/scheduler.py`

The daily-job scheduler (#78): IST run times, exactly once per day, with a run log.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Job` (class) | A daily job: `func(session, today_ist)` runs once per IST day from `run_at` on. | - | worker.jobs |
| `advisory_lock_key` | Stable signed 64-bit advisory-lock key for `job_name` (the same in every process). | - | - |
| `format_last_error` | Return only the exception class; messages can contain personal data or credentials. | - | - |
| `Scheduler` (class) | Runs due `jobs` from a loop (`run`) or one pass at a time (`tick`). | - | worker.runner, worker.tick |
| `Scheduler.run()` | Loop until the stop event is set: heartbeat, run what is due, sleep. | - | - |
| `Scheduler.tick()` | Run every due job once, in order; return the names of the jobs that actually ran. | - | - |

#### `worker/sweep_orphan_id_cards.py`

Daily job: delete ID card files that no `users` row references (#119).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `sweep_orphan_id_cards` | Daily job: delete photo files older than 1 hour that no user row points to; return scanned, referenced, deleted, unexpected_files and delete_errors. | - | worker.jobs |

#### `worker/tick.py`

One wake-up of the worker's duties, for a caller that wakes it (ADR-016).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `TickReport` (class) | What one wake-up did (the JSON answer of `POST /internal/tick`). | - | - |
| `TickRunner` (class) | Runs one pass of the daily jobs and the email outbox; see the module docstring. | - | api.v1.internal |
| `TickRunner.run()` | One pass; `busy` (and nothing done) if a pass is already running in this process. | - | - |
| `build_tick_runner` | The runner the api uses: the real jobs and outbox on the api's own engine. | - | main |

### `app/seed/`
The idempotent seed run by `python -m app.seed`. `base.py` inserts the settings row (every environment). `courts.py` adds AU's real sports and courts when there are no sports. `dev.py`, `slots.py` and `photos.py` build the development sample data (`--dev`). `cli.py` parses arguments and runs one transaction.


#### `seed/base.py`

Base seed for every environment, production included: the settings row, nothing else.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `BaseSeedResult` (class) | What one base seed run created. | - | seed.cli |
| `BaseSeedResult.changed()` | True when the run inserted anything. | - | - |
| `seed_base` | Insert the settings row if it is missing. | - | seed.cli |

#### `seed/cli.py`

`python -m app.seed [--dev]`: the idempotent seed run by the one-shot `migrate` service.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `SeedEnv` (class, MigrationEnv) | `MigrationEnv` plus what the seed itself needs; same files and precedence. | - | - |
| `build_parser` | Command-line options of `python -m app.seed`. | - | - |
| `run_seed` | Run the base seed, then AU's sports (or, with `dev`, the dev seed); one transaction. | - | seed.courts |
| `describe_failure` | The error's type and codes, never its message (which can hold emails or photo paths). | - | - |
| `main` | Parse arguments, check the environment, then seed; return the exit code. | - | seed.__main__ |

#### `seed/courts.py`

AU's real sports and courts, added by `python -m app.seed` to a database that has no sports.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `AuSport` (class) | One sport of the list: its name, how many whole courts, and the word before each number. | - | - |
| `AuSport.court_names()` | `"Court 1"` to `"Court N"` (or `"Net 1"`, ...), lowest number first. | - | - |
| `AuSportsSeedResult` (class) | What one run added. | - | seed.cli |
| `AuSportsSeedResult.changed()` | True when the run inserted anything. | - | - |
| `seed_au_sports` | Add `AU_SPORTS` and their courts while there are no sports at all; else do nothing. | - | seed.cli |

#### `seed/dev.py`

Development seed (`python -m app.seed --dev`): sample data so every screen has something.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `dev_email` | `devseed.<local_part>@ahduni.edu.in`. | - | - |
| `StaffSpec` (class) | One dev staff account; `full_name=None` = pre-created on Staff & roles, never signed in. | - | - |
| `StudentKind` (class, enum.Enum) | Where a dev student is in onboarding and ID verification. | - | - |
| `StudentSpec` (class) | One dev student, `devseed.studentNN@ahduni.edu.in`. | - | - |
| `DevSeedResult` (class) | What one dev seed run created, and the photo files it wrote. | - | seed.cli |
| `DevSeedResult.changed()` | True when the run inserted a row or wrote a file. | - | - |
| `remove_files` | Delete the photo files of a run that did not commit (backstop: the orphan sweep). | - | seed.cli |
| `seed_dev` | Add the dev sample data around `now` (timezone-aware; converted to IST). | - | seed.cli |
| `SampleCourtsResult` (class) | What `seed_sample_courts()` created. | - | - |
| `seed_sample_courts` | Add `SAMPLE_SPORTS` while there are no sports; any sport at all means hands off. | - | - |

#### `seed/photos.py`

Placeholder ID card photos for the dev seed: grey cards, no real person's data.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `placeholder_id_card` | Return a small WebP image of a grey card marked `PLACEHOLDER_TEXT` and its side. | - | e2e_fixtures, seed.dev |

#### `seed/slots.py`

Which slots the dev seed books around "now" (pure functions, no database).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `Slot` (class) | A half-open `[start, end)` window in IST. | - | e2e_fixtures, seed.dev |
| `Slot.day()` | The IST date of `start` (a booking's `booking_date`). | - | - |
| `SeedTimes` (class) | The slots the dev seed books, decided once from "now" (IST). | - | seed.dev |
| `SeedTimes.upcoming_day()` | The IST date of the upcoming bookings. | - | - |
| `SeedTimes.upcoming_is_tomorrow()` | True when fewer than two slots were left today. | - | - |
| `day_slots` | Every slot of `day` in order; a short final slot only if `>= walk_in_cutoff_mins`. | ValueError | e2e_fixtures, seed.dev |
| `plan_seed_times` | Pick the dev seed's slots around `now`; `None` if the hours give no usable slots. | - | seed.dev |

### Top-level modules
`main.py` builds the app. `cli.py` is the operations command line (`grant-super-admin`, `send-test-email`). `e2e_fixtures.py` makes test data for the browser tests and refuses to run unless `APP_ENV=test`.


#### `cli.py`

Operations commands: `python -m app.cli <command>` (`docker compose exec api ...`).

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `run_grant_super_admin` | Grant `super_admin` to `email`, print what changed and return the exit code. | - | - |
| `run_send_test_email` | Send the test message to `address` and return the exit code (never prints secrets). | - | - |
| `build_parser` | The argument parser for `python -m app.cli`. | - | - |
| `main` | Run one command and return the process exit code. | AssertionError | - |

#### `e2e_fixtures.py`

Test data for the Playwright suite (#91): `python -m app.e2e_fixtures reset \| seed-booking \| seed-failed-email \| clock`.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `refuse_unless_test_env` | Raise `PermissionError` unless `APP_ENV` is explicitly `test`. | PermissionError | - |
| `slot_arg` | argparse type of `--slot`: `current`, `next` or `tomorrow-HH:MM` (24-hour). | ArgumentTypeError | - |
| `pick_slot` | `current` (contains `now`), `next` (the one after) or `tomorrow-HH:MM`. | ValueError | - |
| `reset` | Empty the data tables and seed the fixtures. | - | - |
| `seed_booking` | Create one `CONFIRMED` booking through `book_spot` (commits). | LookupError | - |
| `seed_failed_email` | Queue the "You can now book" email for a fixture student and leave it `FAILED` as the worker does after a send that never reached the mail server (commits). | LookupError, ValueError | - |
| `build_parser` | Command line of `python -m app.e2e_fixtures`. | - | - |
| `main` | Run one command; `2` when refused or misused, `1` on any other failure. | - | - |

#### `main.py`

FastAPI application factory and module-level ASGI entrypoint.

| Name | What it does | Raises | Called by |
|---|---|---|---|
| `create_app` | Build and configure the FastAPI application instance. | - | - |

## What this document does not cover

- Field-by-field request and response bodies. Use `/api/v1/docs` when `APP_ENV` is not `production`, or [api-design.md](../../docs/03-architecture/api-design.md).
- Why a rule exists. See the product documents and the decision records in `docs/05-decisions/`.
- Test files. See [testing-strategy.md](../../docs/04-engineering/testing-strategy.md).
