# Project Scope — V1

## In Scope
- Google sign-in (GCP OAuth, no Firebase) restricted to `@ahduni.edu.in`
- Student verification workflow (Pending -> Approved) with program & admission year capture, bulk-approve tools, reject reasons shown to the student, and a **6-month renewal for everyone** with the terms and conditions accepted again at each renewal (ADR-012). Faculty and staff use the same flow
- Same-day student venue booking (default `08:00–20:00` IST, dynamically configurable via `system_settings`) across multiple sports and courts, with a shorter final slot when hours don't divide evenly
- **Per-player capacity (shared courts):** each court has a `capacity` (players per slot); capacity `1` = whole court, higher = shared spots. Each student books one spot per slot, sees only counts (never other students' names), and can **invite friends** with a link to the same slot so each friend books their own spot
- Automated enforcement of configurable daily quota (default 1 hr/sport/day) and mid-slot walk-in cutoff (default 15 mins remaining)
- Configurable student self-cancellation (default 30 mins before start, plus a 3-minute `created_at` grace window while `now_ist < end_time`)
- Admin multi-day and recurring (weekday + date range) slot blocking with 15-minute granularity for WSP & team training
- Automatic cancellation of every overlapping student booking (all spots), quota refund, and email alert on admin block conflicts, and when a sport or court is closed
- Staff manual booking, single-player cancellation with a reason, and **per-player no-show** (after `no_show_after_mins`, with undo) from the staff Today view and its roster
- **Three staff roles** — Super admin, Reception admin, View only — with a Staff & roles page (Super admin only), the `id_approver_roles` setting, and a role-aware staff UI (hidden, not disabled, actions; task-first Home)
- Email notifications: approval, revocation, expiry reminder, admin cancellation
- Compressed (WebP) ID card photo storage for staff re-verification, deleted 6 months after the student stops using the system (ADR-011), or earlier on a Super admin's deletion on the student's request
- Historical booking logs and monthly utilization statistics
- Auto-refreshing (polling) slot grid and staff Today view

## Explicitly Out of Scope (V1)
- **SIS / Academic Registrar Integration:** No API or database link with university enrollment systems. (Deriving admission year from the AU ID / enrollment number format is an open item, not an integration.)
- **Physical Check-In / Attendance Tracking:** Students do not scan QR codes, tap NFC tags, or confirm arrival at courts. (Staff may optionally mark a player as a no-show.)
- **Occupancy Sensors / CCTV Detection:** Empty court detection relies solely on manual staff observation.
- **Equipment Checkout:** Tracking rackets, shuttlecocks, or balls is not part of V1.
- **Group / Party Booking & Team Roster Enforcement:** A student cannot book spots for friends or register a team; each player books their own spot (friends are invited by link). No rules about who must play together or minimum team sizes.
- **Waitlists:** When a slot is full it shows Full; freed spots simply appear on the grid at the next refresh.
- **WebSockets / Push Updates:** Live views use 10–15 second polling.
- **Other sign-in methods:** No phone OTP or email/password login. A phone number is not collected (unconfirmed "?" in the registration questions — open question).
- **Custom per-staff permissions:** Staff get one of the three fixed roles; there are no per-person permission checkboxes.
- **Advance Multi-Day Student Booking (Disabled by Default):** `advance_booking_days` defaults to `0` (same-day only) in V1, though Super admins can raise it later from Booking rules (`/admin/settings`).
