# Project Scope — V1

## In Scope
- Google sign-in (GCP OAuth, no Firebase Auth) restricted to `@ahduni.edu.in`
- Student verification workflow (Pending -> Approved) from the ID card photos only, approving several students at once (rejecting is one student at a time, with a reason each), reject reasons shown to the student, and a **6-month renewal for everyone** (ADR-012). Faculty and staff use the same flow. Programme and admission year are not collected (ADR-014)
- **Terms and conditions** (versioned rules published by a Super admin only, on Rules & regulations) accepted before the ID photos, every time (first sign-in, after a rejection, at every renewal), and again whenever a new version is published
- Same-day student venue booking (default `08:00–21:00` IST, dynamically configurable via `system_settings`) across multiple sports and courts, with a shorter final slot when hours don't divide evenly
- **Whole-court bookings:** one student books the whole court for their group and can share a picture **invite card** with friends (Share, Save image, Copy message). No spots or player counts (ADR-014)
- Automated enforcement of configurable daily quota (default 1 hr/sport/day) and mid-slot walk-in cutoff (default 15 mins remaining)
- Configurable student self-cancellation (default 30 mins before start, plus a 3-minute `created_at` grace window while `now_ist < end_time`)
- Admin multi-day and recurring (weekday + date range) slot blocking with 15-minute granularity for WSP & team training
- Automatic cancellation of every overlapping student booking, quota refund, and email alert on admin block conflicts, and when courts are retired or a sport is closed
- Staff cancellation with a reason from the staff Today view; staff booking on behalf of a student (`POST /admin/bookings/manual`; the page action is not built yet)
- Staff booking courts for themselves on the student Book page, under the student rules (19 Dec 2026, ADR-017)
- **Sports & courts** for Super admins only (`/admin/sports`): add a sport with its number of whole courts, change the number, rename, close or reopen
- **Two staff roles** — Super admin and Admin (Admin can do everything except Sports & courts, the Booking rules and publishing the rules) — with a Staff & roles page and a role-aware staff UI (hidden, not disabled, actions; task-first Home)
- Email notifications: approval, revocation, expiry reminder, admin cancellation
- Compressed (WebP) ID card photo storage for staff re-verification, deleted 6 months after the student stops using the system (ADR-011), or earlier on a Super admin's deletion on the student's request
- Historical booking logs and monthly utilization statistics
- Auto-refreshing (polling) slot grid and staff Today view
- Installable app (PWA) with a service worker: the app shell is kept for fast opening, `/api` answers are never cached, and a new version waits for the student to press Reload (ADR-015)

## Explicitly Out of Scope (V1)
- **SIS / Academic Registrar Integration:** No API or database link with university enrollment systems.
- **Physical Check-In / Attendance Tracking:** Students do not scan QR codes, tap NFC tags, or confirm arrival at courts, and staff do not mark no-shows (removed 14 Dec 2026, ADR-014).
- **Occupancy Sensors / CCTV Detection:** Empty court detection relies solely on manual staff observation.
- **Equipment Checkout:** Tracking rackets, shuttlecocks, or balls is not part of V1.
- **Team Roster Enforcement:** The booker does not list who plays with them; the app does not register teams. No rules about who must play together or minimum team sizes.
- **Waitlists:** When a court is booked it shows Booked; a freed court simply appears on the grid at the next refresh.
- **WebSockets / Push Updates:** Live views use 15–30 second polling, paused in hidden tabs (ADR-007, amended 22 Dec 2026).
- **Other sign-in methods:** No phone OTP or email/password login. A phone number is not collected (decided 13 Dec 2026).
- **Custom per-staff permissions:** Staff get one of the two fixed roles; there are no per-person permission checkboxes.
- **Per-court management, capacity and deleting sports or courts:** the Sports & courts page (in scope, above) has no per-court screen, no capacity or spots, and no delete. The Programmes page was removed (14 Dec 2026); programmes are not used. The Help & how-to page was removed too.
- **Advance Multi-Day Student Booking (Disabled by Default):** `advance_booking_days` defaults to `0` (same-day only) in V1, though Super admins can raise it later from Booking rules (`/admin/settings`).
