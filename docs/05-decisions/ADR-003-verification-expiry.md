# ADR-003: Verification Expires (Configurable, Nothing Hardcoded)
- **Status:** Accepted (2026-12-11). Supersedes "approval never expires" in ADR-002 / FR-04.
- **Context:** With one-time verification, students would keep booking access after they graduate. Courses last 4 years for most programs and 5 for IMBA, IMBTech, Life Sciences, etc. The team also proposed periodic re-verification (e.g., every 6 months) but asked that **no duration be hardcoded, not even as a default**. Whether the admission year can be derived from the AU ID / enrollment number format is still being checked.
- **Decision:**
  - Students select **program** and **admission year** on `/onboarding/details`; admins verify them against the ID card and can correct them.
  - Programs (name + `duration_years`) are an admin-managed table; no production seed.
  - On approval, `verified_until` = the **earliest** of the configured limits: `approval date + verification_validity_months` and/or `academic_year_end` of year `admission_year + duration_years`. Both settings are `NULL` until the sports department decides them. If neither applies, the admin must enter `verified_until` manually — an approved student can **never** be without an expiry date (DB check constraint).
  - New status `EXPIRED`. A daily job sends a reminder `expiry_reminder_days` before (default 30), then expires the user and transitions confirmed bookings dated after `verified_until` to `CANCELLED_BY_ADMIN` with reason `VERIFICATION_EXPIRED`, restoring quotas. The expiry sweep sends no cancellation email on the expiry day.
  - Renewal: student re-uploads ID → `PENDING` → re-approval, or an admin extends `verified_until`.
- **Consequences:** Graduates lose access automatically; the policy can change without code changes; until settings are configured, admins type an expiry date on every approval.
