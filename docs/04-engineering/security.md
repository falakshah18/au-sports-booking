# Security Controls & Environment Variables
- Strict `@ahduni.edu.in` domain validation on OAuth login.
- `HttpOnly; SameSite=Lax` JWT session cookies (with `exp` set via `JWT_EXPIRE_MINUTES` and `Secure` controlled by `COOKIE_SECURE` so local HTTP/LAN testing works without dropping cookies) and restricted CORS origin.
- Parameterized SQLAlchemy queries, database-backed `require_admin` dependency checks, Nginx/API rate limiting (`limit_req` / per-user throttling on `/bookings`, `/me/onboarding`, and `/auth/google` to prevent booking spam and upload flooding), and private ID card storage outside public web roots (served exclusively via admin-authenticated `/api/v1/admin/users/{id}/id-card/{side}`).
- Infrastructure secrets managed via `.env` (operational rules live in `system_settings` in PostgreSQL):
  - `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `JWT_SECRET`, `JWT_EXPIRE_MINUTES` (default `10080`), `COOKIE_SECURE` (`false` in dev, `true` in HTTPS prod), `ADMIN_EMAILS` (initial bootstrap only), `CORS_ORIGINS`, `ID_CARD_STORAGE_DIR`
  - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`
