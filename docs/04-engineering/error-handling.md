# API Error Handling Standard
All API errors return `{ "error_code": "...", "message": "..." }`:
- `401 UNAUTHENTICATED` — Missing/expired session
- `403 DOMAIN_RESTRICTED` — Non-`@ahduni.edu.in` account
- `403 ACCOUNT_UNVERIFIED` — Status is `PENDING` or `REVOKED` (or student onboarding incomplete)
- `403 FEATURE_DISABLED` — Action disabled in `system_settings` (e.g., `enable_self_cancellation = false`)
- `400 INVALID_WINDOW` — Outside configured operating hours, advance booking window, or `< walk_in_cutoff_mins` remaining
- `400 CANCELLATION_WINDOW_CLOSED` — Self-cancellation attempted `< self_cancel_cutoff_mins` before `start_time` or on a non-`CONFIRMED` booking
- `400 INVALID_OVERRIDE` — Invalid `NO_SHOW` or `CANCEL` transition for current booking status/time
- `400 INVALID_SETTINGS` — Invalid `system_settings` payload (e.g., `opening_time >= closing_time` or negative cutoffs)
- `400 INVALID_ID_CARD_FILE` — Missing, unsupported MIME type (`JPEG`/`PNG`/`WebP` only), or oversized (`> 5 MB`) ID card photo
- `409 QUOTA_EXCEEDED` — Daily sport booking quota already reached
- `409 SLOT_UNAVAILABLE` — Slot already booked or blocked
