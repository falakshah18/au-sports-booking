# Role-Based Access Control (RBAC)

- **Student (`PENDING` / `REVOKED`):** View live slot grid, profile, and `/onboarding` ID card upload/re-upload only.
- **Student (`APPROVED`):** View grid, book slots within `advance_booking_days` and `system_settings` quotas/cutoffs, self-cancel when `enable_self_cancellation` is enabled (`>= self_cancel_cutoff_mins` before start), and view personal booking history.
- **Admin (`admin`):** Full student privileges plus user verification/revocation, role promotion/demotion, manual future-date bookings & reschedules, booking overrides/no-show releases, single/recurring slot blocking, sports/venues CRUD, live `system_settings` updates, analytics/CSV/Excel exports, and `audit_logs` inspection.
