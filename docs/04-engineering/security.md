# Security Controls & Environment Variables

- **Sign-in:** GCP OAuth client with the consent screen set to **Internal** (AU Workspace only), plus strict `@ahduni.edu.in` / `hd` validation on the backend.
- **Sessions:** `HttpOnly; SameSite=Lax` JWT cookies (with `exp` set via `JWT_EXPIRE_MINUTES` and `Secure` controlled by `COOKIE_SECURE` so local HTTP/LAN testing works without dropping cookies), restricted CORS origin, and **double-submit CSRF tokens** (`csrf_token` cookie + `X-CSRF-Token` header) with an `Origin` check on all mutations.
- **Authorization (RBAC):** Four roles — `student`, `super_admin`, `reception_admin`, `view_only` — with the capability matrix in [permissions.md](../03-architecture/permissions.md) and the allowed roles listed on every endpoint in [api-design.md](../03-architecture/api-design.md).
  - Enforced **on the server, on every endpoint**, by one FastAPI permission dependency. The role (and `id_approver_roles` from `system_settings`) is read from the database on each request, never from the JWT or the client. A staff role that is not allowed gets `403 FORBIDDEN_ROLE`; a student calling a staff-only endpoint gets `403 FORBIDDEN` ([error-handling.md](./error-handling.md)).
  - **Hiding is not security.** The UI hides navigation and buttons a role can never use, but that is only for clarity. Every check is repeated on the server, so a View only user calling a change endpoint directly is refused the same way.
  - **Deny by default:** an `/admin/*` route with no permission declared must not be reachable; a test fails if any admin route is missing from the role-matrix test table ([testing-strategy.md](./testing-strategy.md)).
  - Staff roles cannot book courts or upload ID cards; students cannot reach any `/admin/*` endpoint.
- **Least privilege for staff:** A new staff member is View only unless a Super admin picks another role (`POST /admin/staff` defaults to `view_only`). Granting Super admin asks for a second confirmation in the UI. At least one signed-in Super admin must always remain (`409 LAST_SUPER_ADMIN`). Role changes and removals take effect on the person's next request. `SUPER_ADMIN_EMAILS` is used only to create the first Super admin account(s) at first sign-in.
- **Privacy between students:** Student-facing responses (`GET /slots`, `GET /me/bookings`, `POST /bookings`) contain only counts (`capacity`, `booked_count`, `spots_left`) and the caller's own booking id — never another student's name, email, programme, or id. Names, programme, admission year, and email appear only in staff endpoints (Today board, roster, history, ID checks). Invite links carry only the sport, court, and start time. ID card photos are served only to ID approvers.
- **IDOR checks:** Path and query ids are type-validated (UUID / integer). Student endpoints always filter by the signed-in user, so another student's booking id returns `404 NOT_FOUND`. Staff endpoints check the permission first, then that the target is the right kind of record: `/admin/staff/{id}` must be a staff member, the ID card stream must be a student with photos, the override booking must exist, and the roster `venue_id` must be a real court.
- **Input & queries:** Pydantic validation and parameterized SQLAlchemy queries only.
- **Rate limiting:** Nginx `limit_req` uses `limit_req_status 429;` and `error_page 429 = @rate_limited;`. Define `location @rate_limited { default_type application/json; return 429 '{"error_code":"RATE_LIMITED","message":"Too many requests. Please slow down."}'; }` so the named location actually emits the JSON error. Also apply per-user throttling on `/bookings`, `/bookings/{id}/cancel`, `/admin/bookings/{id}/override` (no-show, undo no-show, cancel), `/me/onboarding`, and `/auth/google` to prevent booking spam, no-show/undo flapping, and upload flooding (`429 RATE_LIMITED`).
- **ID card photos:** Server-side MIME sniffing (Pillow's detected format, never the client `Content-Type`), `HEIC`/`HEIF` decoding via `pillow-heif` (fallback when client-side conversion fails), decompression-bomb guards (below), and re-encoding to WebP with Pillow (neutralizes malformed/malicious files and strips EXIF/GPS metadata), random file names, stored outside public web roots on a private volume, served exclusively via `/api/v1/admin/users/{id}/id-card/{side}` to roles in `id_approver_roles`. A re-upload replaces the existing photos only after the DB path/status update commits; if that update fails after new photo files were written, the newly written files are deleted and the existing photos are retained. Retained for staff re-verification with recorded student consent (`id_card_consent_at`, DPDP Act); deletable by a Super admin on the student's request.
- **Decompression-bomb guards:** Register `pillow-heif` (`register_heif_opener()`) so `HEIC`/`HEIF` goes through the same `Image.open` path; set `Image.MAX_IMAGE_PIXELS` explicitly (e.g., `50_000_000`, enough for 48 MP phone photos) and treat `DecompressionBombWarning` as an error, since Pillow only raises `DecompressionBombError` above twice the limit; check the header `size` before `load()`; apply `ImageOps.exif_transpose()` before stripping metadata so photos are not stored sideways; and decode in a bounded thread pool so concurrent uploads cannot exhaust VM memory. Any failure (undecodable file, pixel limit exceeded) returns `400 INVALID_ID_CARD_FILE`. Files left behind by a failed post-commit delete (re-upload or staff deletion) are removed by the worker's daily orphan sweep ([booking-engine.md §6](../03-architecture/booking-engine.md)).
- **Audit:** Every staff mutation — including staff added, role changed, or removed, no-show and undo no-show, a staff cancellation, court capacity changes, closing a sport or court, and settings changes such as `id_approver_roles` — is written to the immutable `audit_logs` table with who, what, when, and the before/after values. Only Super admins can read the Activity log.

## Environment Variables

Infrastructure configuration and secrets are loaded via `.env` and validated at startup by `AppConfig` (`backend/app/core/config.py`). Operational rules (booking hours, quotas, cutoffs) live in `system_settings` in PostgreSQL, not in environment variables.

| Variable | Type / Default | Validation & Production Rules |
| --- | --- | --- |
| `APP_ENV` | `development` \| `test` \| `production` (default `development`) | Must be one of the three environments. |
| `LOG_LEVEL` | `DEBUG` \| `INFO` \| `WARNING` \| `ERROR` (default `INFO`) | Valid logging level. |
| `DATABASE_URL` | `SecretStr`, required | Must use `postgresql+asyncpg://`; least-privilege app role. |
| `MIGRATION_DATABASE_URL` | `SecretStr \| None` (default `None`) | Must use `postgresql+asyncpg://` when set; owner role for Alembic/seed; required in production. |
| `GOOGLE_CLIENT_ID` | `str` (default `""`) | Public OAuth client ID; in production must be non-empty and end with `.apps.googleusercontent.com`. |
| `JWT_SECRET` | `SecretStr`, required | Non-empty; in production must be at least 32 bytes and not a `CHANGE_ME` placeholder. |
| `JWT_EXPIRE_MINUTES` | `int` (default `10080`) | Must be `> 0`. |
| `COOKIE_SECURE` | `bool` (default `false`) | Must be `true` in production. |
| `SUPER_ADMIN_EMAILS` | comma-separated → `list[str]` (default empty) | Trimmed, lowercased; every entry must be a valid `@ahduni.edu.in` address (read only when a new user row is created). |
| `CORS_ORIGINS` | comma-separated → `list[str]` (default `http://localhost:5173,http://localhost:8080`) | Exact `scheme://host[:port]`; `*` rejected; all entries must use `https://` in production. |
| `ID_CARD_STORAGE_DIR` | `Path` (default `/data/id-cards`) | Must be an absolute path outside the public web root. |
| `SMTP_HOST` | `str` (default `mailpit`) | SMTP server hostname. |
| `SMTP_PORT` | `int` (default `1025`) | Must be between `1` and `65535`. |
| `SMTP_USER` / `SMTP_PASSWORD` | `str \| None` / `SecretStr \| None` (default `None`) | Must provide both or neither. |
| `SMTP_FROM` | `str` (default `AU Sports <sports-noreply@ahduni.edu.in>`) | Must contain a valid email address with no newline characters. |
| `SMTP_SECURITY` | `starttls` \| `ssl` \| `none` (default `none`) | `none` is forbidden in production. |
| `EMAIL_MAX_PER_MINUTE` | `int` (default `20`) | Must be `>= 1`. |
| `EMAIL_DAILY_LIMIT` | `int` (default `1800`) | Must be `>= 1` (headroom under Gmail's ~2,000/day limit). |
| `EMAIL_MAX_ATTEMPTS` | `int` (default `8`) | Must be `>= 1`. |

## Secrets Handling

The `.env` file exists only on the deployment VM with permissions `600` (`chmod 600 .env`) and owned by the deploy user. Secrets must never be committed to git or pasted into issues, pull requests, screenshots, or application logs (`SecretStr` redacts values in `repr()` and `model_dump()`, and startup validation errors report variable names only). If any secret is ever exposed, rotate it immediately: rotating `JWT_SECRET` invalidates all active sessions (signing everyone out), and exposed SMTP or database passwords must be rotated in Google Workspace / PostgreSQL and updated in `.env` followed by a service restart.
