# Role-Based Access Control (RBAC)

- **Student (`PENDING` / `REVOKED` / `EXPIRED`):** View live slot grid, profile, and `/onboarding` (program, admission year, ID card upload/re-upload) only.
- **Student (`APPROVED`):** View grid, book slots within `advance_booking_days`, `system_settings` quotas/cutoffs, and up to their `verified_until` date, self-cancel when `enable_self_cancellation` is enabled (`>= self_cancel_cutoff_mins` before start, or within the 3-minute `created_at` grace window while `now_ist < end_time`), and view personal booking history.
- **Admin (`admin`):** Full student privileges (admins never expire) plus user verification/revocation, `verified_until` extension and program/year correction, ID photo deletion on request, role promotion/demotion, optional manual future-date bookings, booking overrides/no-show releases, single/recurring slot blocking, sports/venues/programs CRUD, live `system_settings` updates, analytics/CSV/Excel exports, and `audit_logs` inspection.
