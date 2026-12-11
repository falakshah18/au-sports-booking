# Security Controls & Environment Variables

- **Sign-in:** GCP OAuth client with the consent screen set to **Internal** (AU Workspace only), plus strict `@ahduni.edu.in` / `hd` validation on the backend.
- **Sessions:** `HttpOnly; SameSite=Lax` JWT cookies (with `exp` set via `JWT_EXPIRE_MINUTES` and `Secure` controlled by `COOKIE_SECURE` so local HTTP/LAN testing works without dropping cookies), restricted CORS origin, and **double-submit CSRF tokens** (`csrf_token` cookie + `X-CSRF-Token` header) with an `Origin` check on all mutations.
- **Authorization:** Database-backed `require_admin` / verification checks on every request (status and role are never trusted from the JWT).
- **Input & queries:** Pydantic validation and parameterized SQLAlchemy queries only.
- **Rate limiting:** Nginx `limit_req` plus per-user throttling on `/bookings`, `/me/onboarding`, and `/auth/google` to prevent booking spam and upload flooding.
- **ID card photos:** Server-side MIME sniffing and re-encoding to WebP with Pillow (neutralizes malformed/malicious files and strips EXIF/GPS metadata), random file names, stored outside public web roots on a private volume, served exclusively via admin-authenticated `/api/v1/admin/users/{id}/id-card/{side}`. Kept permanently with recorded student consent (`id_card_consent_at`, DPDP Act); deletable by an admin on request.
- **Audit:** Every admin mutation is written to the immutable `audit_logs` table.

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
