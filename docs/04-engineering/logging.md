# Audit & Application Logging

## Application Logs (Structured JSON in IST)

Both the FastAPI server (`app/main.py`) and the background worker (`app/worker/__main__.py`) write **one JSON object per line** to `stdout` in IST (`Asia/Kolkata`, `+05:30`). Uvicorn's built-in access log is disabled (`--no-access-log`) in favor of `app.access`.

### Standard Fields

| Field | Description |
| --- | --- |
| `ts` | ISO 8601 timestamp in IST (`+05:30`) |
| `level` | Log level (`DEBUG`, `INFO`, `WARNING`, `ERROR`) |
| `logger` | Logger name (e.g., `app.access`, `app.core.errors`, `uvicorn.error`) |
| `msg` | Short log message (JWT-like tokens redacted) |
| `request_id` | Correlation ID from validated incoming `X-Request-ID` or generated UUID4 hex (included whenever inside an HTTP request) |
| `exc` | Formatted traceback (present only on logged exceptions) |

### HTTP Access Log Fields (`logger="app.access"`)

One `INFO` line is emitted per HTTP request (`DEBUG` for `/api/v1/health` and `/api/v1/health/live`):

- `method` — HTTP method (`GET`, `POST`, `PATCH`, `DELETE`, etc.)
- `route` — Matched route template (e.g., `/api/v1/bookings/{booking_id}`) or `unmatched`; **never** the raw URL path or query string (query params like `q=` can contain student names and emails)
- `status` — HTTP status code
- `duration_ms` — Request duration in milliseconds
- `client_ip` — First `X-Forwarded-For` hop set by Nginx (kept only in short-retention application logs per DPDP Act)
- `user_id` — Authenticated user UUID when set on `request.state` (never email or name)

### No-PII & Secret Redaction Rule

- Never log request/response bodies, cookies, `Authorization` or `X-CSRF-Token` headers, Google ID tokens, JWTs, student names, or email addresses.
- A logging filter automatically masks any `extra` key containing `password`, `secret`, `token`, `authorization`, `cookie`, `csrf`, `id_token`, `jwt`, or `email`, and redacts JWT-looking strings (`eyJ...`) in log messages.
- **Support workflow:** Every response includes `X-Request-ID`, and `500 SERVER_ERROR` responses also return `"request_id"` in the JSON body. When a student or staff member reports an error, support asks for the request ID shown on the error screen to look up the matching log lines without logging personal data.

## Database Audit Trail (`audit_logs`)

Every admin mutation (user approval/revocation, `verified_until` extension, program/year correction, ID photo deletion, role change, block create/edit/delete, manual booking, booking override, sport/venue/program CRUD, and `system_settings` updates) writes an immutable row to `audit_logs` (`actor_id`, `action_type`, `target_type`, `target_id`, `details`, `created_at`) viewable via `/admin/audit-logs`.
