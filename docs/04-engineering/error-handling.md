# API Error Handling Standard
All API errors return `{ "error_code": "...", "message": "..." }`:
- `401 UNAUTHENTICATED` — Missing/expired session
- `403 DOMAIN_RESTRICTED` — Non-`@ahduni.edu.in` account
- `403 ACCOUNT_UNVERIFIED` — Status is `PENDING`, `REVOKED`, or `EXPIRED`, student onboarding incomplete, or booking date after `verified_until`
- `403 CSRF_FAILED` — Missing or mismatched `X-CSRF-Token` header, or disallowed `Origin`
- `403 FEATURE_DISABLED` — Action disabled in `system_settings` (e.g., `enable_self_cancellation = false`)
- `403 FORBIDDEN` — Insufficient permissions (e.g., student calling `/admin/*`, cancelling another user's booking, or admin self-demotion)
- `404 NOT_FOUND` — Requested booking, user, sport, venue, block, or ID card image does not exist
- `400 INVALID_WINDOW` — Outside configured operating hours, advance booking window, or `< walk_in_cutoff_mins` remaining
- `400 CANCELLATION_WINDOW_CLOSED` — Self-cancellation attempted on a non-`CONFIRMED` booking, at/after `start_time` when outside the 3-minute `created_at` grace window (including when cutoff is `0`), or `< self_cancel_cutoff_mins` before `start_time` outside that window
- `400 INVALID_OVERRIDE` — Invalid `NO_SHOW` or `CANCEL` transition for current booking status/time (including losing a race to another transition), or `CANCEL` with a blank `reason`
- `400 INVALID_SETTINGS` — Invalid `system_settings` payload (e.g., `opening_time >= closing_time` or negative cutoffs)
- `400 INVALID_ONBOARDING` — User is already `APPROVED`, missing/inactive program, implausible admission year, or storage consent not given
- `400 VERIFICATION_EXPIRY_REQUIRED` — Approval attempted with no configured expiry limit and no `verified_until` provided
- `400 INVALID_BLOCK_RANGE` — Recurring block span exceeds `max_block_series_days` or matches no dates
- `400 INVALID_ID_CARD_FILE` — Missing, unsupported MIME type (`JPEG`/`PNG`/`WebP`/`HEIC`/`HEIF` only), or oversized (`> 5 MB`) ID card photo, or a file that fails to decode or exceeds the pixel limit (decompression-bomb guard)
- `409 QUOTA_EXCEEDED` — Daily sport booking quota (or `max_courts_per_day`) already reached
- `409 SLOT_UNAVAILABLE` — Slot already booked or blocked, the slot's sport or court is inactive, or a new/edited admin block range overlaps an existing block on that venue
- `409 SPORT_INACTIVE` — Court/venue creation under an inactive sport (`POST /admin/venues`). UI copy: *"This sport is inactive. Reactivate it before adding courts."*
- `409 DUPLICATE_RESOURCE` — Duplicate unique resource name (e.g., `sports.name` or `programs.name`)
- `429 RATE_LIMITED` — Rate limit exceeded on API or Nginx (`limit_req_status 429`)

Map PostgreSQL `exclusion_violation` (`23P01`, booking or block overlap) to `409 SLOT_UNAVAILABLE` and `unique_violation` (`23505`) to `409 DUPLICATE_RESOURCE`; never return raw database errors.
