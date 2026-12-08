# REST API Specification (FastAPI — `/api/v1`)

## Auth & Profile
- `POST /auth/google` — Verify Google ID token (`@ahduni.edu.in`), set `HttpOnly` JWT cookie
- `POST /auth/logout` — Clear session cookie
- `GET /me` — Current user profile, status, and `approved_until`
- `PATCH /me/onboarding` — Save initial `full_name` and `enrollment_no`

## Student Booking
- `GET /sports` — Active sports and venues
- `GET /slots/today?sport_id={id}` — Today's `08:00–20:00` availability grid
- `GET /me/quota/today` — Used vs. available sport quotas today
- `POST /bookings` — Atomic same-day slot reservation
- `GET /me/bookings` — Active and historical bookings
- `POST /bookings/{id}/cancel` — Optional self-cancellation (`>= 30 mins` before start)

## Admin Operations
- `GET /admin/users?status=PENDING&q=...` — Searchable user list
- `POST /admin/users/bulk-approve` — Batch approve selected users for the academic year
- `PATCH /admin/users/{id}/status` — Approve, revoke, or reject individual user
- `POST /admin/blocks/preview` & `POST /admin/blocks` — Preview conflicts and create single/recurring blocks
- `DELETE /admin/blocks/{id}` — Remove an admin block
- `POST /admin/bookings/{id}/override` — Cancel booking or mark `NO_SHOW`
- `GET /admin/analytics?month=YYYY-MM` & `GET /admin/bookings/history` — Monthly stats and CSV logs
