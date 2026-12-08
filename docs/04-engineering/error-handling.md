# API Error Handling Standard
All API errors return `{ "error_code": "...", "message": "..." }`:
- `401 UNAUTHENTICATED` — Missing/expired session
- `403 DOMAIN_RESTRICTED` — Non-`@ahduni.edu.in` account
- `403 ACCOUNT_UNVERIFIED` — Status is `PENDING`, `EXPIRED`, or `REVOKED`
- `400 INVALID_WINDOW` — Outside `08:00–20:00`, not today, or `< 15 mins` remaining
- `409 QUOTA_EXCEEDED` — Daily 1-hour limit for this sport already used
- `409 SLOT_UNAVAILABLE` — Slot already booked or blocked
