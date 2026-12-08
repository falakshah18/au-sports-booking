# Project Scope — V1

## In Scope
- Google OAuth login restricted to `@ahduni.edu.in`
- One-time first-login digital verification workflow (Pending -> Approved) with bulk-approve tools; approval never expires
- Same-day student venue booking (`08:00–20:00` IST) across multiple sports and courts
- Automated enforcement of 1-hour/sport/day quota and 15-minute remaining mid-slot cutoff
- Optional 30-minute pre-start student self-cancellation
- Admin multi-day and recurring slot blocking (supporting 30-minute granularity for WSP & team training)
- Automatic student booking cancellation, quota refund, and email alert on admin block conflicts
- Admin manual override / no-show release
- Historical booking logs and monthly utilization statistics

## Explicitly Out of Scope (V1)
- **SIS / Academic Registrar Integration:** No API or database link with university enrollment systems.
- **Physical Check-In / Attendance Tracking:** Students do not scan QR codes, tap NFC tags, or confirm arrival at courts.
- **Occupancy Sensors / CCTV Detection:** Empty court detection relies solely on manual admin observation.
- **Equipment Checkout:** Tracking rackets, shuttlecocks, or balls is not part of V1.
- **Team / Multi-Player Roster Enforcement:** Bookings are tied to the single booking student's ID.
- **Advance Multi-Day Student Booking:** Students cannot book tomorrow or future dates in V1.
