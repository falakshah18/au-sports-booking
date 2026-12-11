# API Error Handling Standard

All API errors return `{ "error_code": "...", "message": "..." }` (with an optional `"details"` object on validation/domain errors, and `"request_id"` on `500 SERVER_ERROR` so users can quote it to support):

- `401 UNAUTHENTICATED` — Missing or expired session
- `403 DOMAIN_RESTRICTED` — Non-`@ahduni.edu.in` account
- `403 ACCOUNT_UNVERIFIED` — Status is `PENDING`, `REVOKED`, or `EXPIRED`, student onboarding incomplete, or booking date after `verified_until`
- `403 CSRF_FAILED` — Missing or mismatched `X-CSRF-Token` header, or disallowed `Origin`
- `403 FEATURE_DISABLED` — Action disabled in `system_settings` (e.g., `enable_self_cancellation = false`)
- `403 FORBIDDEN` — Generic authorization refusal (e.g., a student calling a staff-only `/admin/*` route)
- `403 FORBIDDEN_ROLE` — Staff account lacks the required staff role permission (e.g., Sports Staff calling a Super Admin endpoint)
- `404 NOT_FOUND` — Requested route or resource does not exist
- `405 METHOD_NOT_ALLOWED` — HTTP method is not supported for the matched route
- `400 INVALID_WINDOW` — Outside configured operating hours, advance booking window, or `< walk_in_cutoff_mins` remaining
- `400 CANCELLATION_WINDOW_CLOSED` — Self-cancellation attempted `< self_cancel_cutoff_mins` before `start_time` (outside the 3-minute grace window) or on a non-`CONFIRMED` booking
- `400 INVALID_OVERRIDE` — Invalid `NO_SHOW` or `CANCEL` transition for current booking status/time
- `400 NO_SHOW_TOO_EARLY` — Staff attempted to mark a booking as `NO_SHOW` before the allowed window
- `400 INVALID_SETTINGS` — Invalid `system_settings` payload (e.g., `opening_time >= closing_time` or negative cutoffs)
- `400 INVALID_ONBOARDING` — Missing/inactive program, implausible admission year, or storage consent not given
- `400 VERIFICATION_EXPIRY_REQUIRED` — Approval attempted with no configured expiry limit and no `verified_until` provided
- `400 INVALID_BLOCK_RANGE` — Recurring block span exceeds `max_block_series_days` or matches no dates
- `400 INVALID_ID_CARD_FILE` — Missing, unsupported MIME type (`JPEG`/`PNG`/`WebP` only), or oversized (`> 5 MB`) ID card photo
- `409 QUOTA_EXCEEDED` — Daily sport booking quota already reached
- `409 ALREADY_BOOKED_THIS_SLOT` — Student already holds an active booking for the same slot
- `409 SLOT_FULL` — Shared court spot capacity for the slot is already full
- `409 SLOT_UNAVAILABLE` — Slot already booked or blocked
- `409 DUPLICATE_RESOURCE` — Duplicate unique resource name (e.g., sport, court, or program)
- `409 ALREADY_STAFF` — User already holds a staff role
- `409 LAST_SUPER_ADMIN` — Action would remove or demote the last active Super Admin
- `422 VALIDATION_ERROR` — Request payload, path, or query failed schema validation (`details.errors` contains `loc`, `msg`, `type` only — never raw `input` or `ctx`)
- `429 RATE_LIMITED` — Per-user or Nginx request rate limit exceeded
- `503 SERVICE_UNAVAILABLE` — Dependent service temporarily unavailable
- `500 SERVER_ERROR` — Unexpected internal server error (returns generic message + `request_id`; never leaks exception text or stack traces)
