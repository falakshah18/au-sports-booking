# Project Scope — V1

## In Scope
- Google sign-in (GCP OAuth, no Firebase) restricted to `@ahduni.edu.in`
- Student verification workflow (Pending -> Approved) with program & admission year capture, bulk-approve tools, and **configurable verification expiry** (periodic re-verification and/or course end; no hardcoded durations)
- Same-day student venue booking (default `08:00–20:00` IST, dynamically configurable via `system_settings`) across multiple sports and courts, with a shorter final slot when hours don't divide evenly
- Automated enforcement of configurable daily quota (default 1 hr/sport/day) and mid-slot walk-in cutoff (default 15 mins remaining)
- Configurable student self-cancellation (default 30 mins before start, plus a 3-minute `created_at` grace window while `now_ist < end_time`)
- Admin multi-day and recurring (weekday + date range) slot blocking with 15-minute granularity for WSP & team training
- Automatic student booking cancellation, quota refund, and email alert on admin block conflicts
- Admin manual override / no-show release
- Email notifications: approval, revocation, expiry reminder, admin cancellation
- Compressed (WebP) ID card photo storage for staff re-verification, retained until an admin deletes the photos on the student's request
- Historical booking logs and monthly utilization statistics
- Auto-refreshing (polling) slot grid and admin floor view

## Explicitly Out of Scope (V1)
- **SIS / Academic Registrar Integration:** No API or database link with university enrollment systems. (Deriving admission year from the AU ID / enrollment number format is an open item, not an integration.)
- **Physical Check-In / Attendance Tracking:** Students do not scan QR codes, tap NFC tags, or confirm arrival at courts.
- **Occupancy Sensors / CCTV Detection:** Empty court detection relies solely on manual admin observation.
- **Equipment Checkout:** Tracking rackets, shuttlecocks, or balls is not part of V1.
- **Team / Multi-Player Roster Enforcement & Per-Player Capacity:** Bookings are tied to the single booking student and reserve the whole court (capacity schema to be shared later).
- **WebSockets / Push Updates:** Live views use 10–15 second polling.
- **Other sign-in methods:** No phone OTP or email/password login.
- **Advance Multi-Day Student Booking (Disabled by Default):** `advance_booking_days` defaults to `0` (same-day only) in V1, though admins can raise it later from `/admin/settings`.
