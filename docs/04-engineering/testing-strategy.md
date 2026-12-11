# Testing Strategy

## Backend (`pytest` + `pytest-asyncio` + `httpx`, against a real PostgreSQL 16)
- **Rule Tests:** Same-sport multi-court blocking, cross-sport allowance, 15-minute mid-slot cutoff boundary, 30-minute WSP partial slot trimming, and the shorter final slot (e.g., `08:10–20:00` → `19:10–20:00`).
- **Self-Cancellation Tests:** 3-minute `created_at` grace cancel before and during the slot, slot released only when `walk_in_cutoff_mins` remain, quota restored, and `400 CANCELLATION_WINDOW_CLOSED` once grace expires or the booking is `NO_SHOW`/not `CONFIRMED`.
- **Concurrency Tests:** 10 parallel `asyncio.gather` requests for the same slot verifying 1 success (`201`) and 9 conflicts (`409`).
- **Preemption Tests:** Admin block overlapping an active booking auto-cancels the booking, restores the student's daily sport quota, and writes an `email_outbox` row; deactivating a sport/venue cancels its future `CONFIRMED` bookings the same way.
- **Recurring Block Tests:** Weekday + date-range expansion, `max_block_series_days` limit, series edit/delete.
- **Block Integrity Tests:** Overlapping `admin_blocks` on one venue rejected (`409` + `EXCLUDE`), atomic series edit (no transient self-overlap), and `start_time < end_time` enforced on both tables.
- **Verification Expiry Tests:** `verified_until` = earliest configured limit; approval refused when nothing is configured and no override given; booking after `verified_until` rejected; reminder sent exactly once; expiry sweep sets `EXPIRED` and cancels later bookings; admin extension restores `APPROVED`.
- **Security Tests:** Non-AU domain rejected, CSRF header required on mutations, ID card endpoints admin-only, uploads re-encoded to WebP with metadata stripped, `HEIC`/`HEIF` accepted via the `pillow-heif` fallback, and oversized/decompression-bomb images rejected.
- **Email Outbox Tests:** Retry/backoff, `SKIP LOCKED` claiming, throttling.

## Frontend
- **Vitest + React Testing Library:** Slot cell states, quota banner, booking modal `409` handling, onboarding form validation.
- **Playwright (end-to-end):** Sign-in (stubbed Google token) → onboarding → admin approve → book → cancel, plus admin block preemption.

## CI (GitHub Actions)
On every PR: `ruff` + type checks + `pytest` (with a PostgreSQL service container), frontend lint + `tsc` + Vitest + production build, and Playwright against Docker Compose.
