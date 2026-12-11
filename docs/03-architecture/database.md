# Database Schema (PostgreSQL 16 + Alembic Migrations)

> Accessed via SQLAlchemy 2.x **async** ORM with the `asyncpg` driver. Settings marked **no default** are seeded as `NULL` and must be decided by the sports department ([Open Items](../06-open-items.md)).

## Tables
1. **`system_settings`:** Singleton config row (`id INTEGER PK CHECK (id = 1)`), `opening_time (TIME, default '08:00')`, `closing_time (TIME, default '20:00')`, `slot_duration_mins (INT, default 60)`, `block_granularity_mins (INT, default 15)`, `max_block_series_days (INT, default 183)`, `quota_scope ('per_sport'|'per_court', default 'per_sport')`, `default_daily_quota (INT, default 1)`, `max_courts_per_day (INT NULLABLE, default NULL)`, `walk_in_cutoff_mins (INT, default 15)`, `enable_self_cancellation (BOOLEAN, default true)`, `self_cancel_cutoff_mins (INT, default 30)`, `advance_booking_days (INT, default 0)`, `verification_validity_months (INT NULLABLE, no default — 6 proposed)`, `academic_year_end_month (SMALLINT NULLABLE, no default)`, `academic_year_end_day (SMALLINT NULLABLE, no default)`, `expiry_reminder_days (INT, default 30)`, `updated_by (UUID NULLABLE, FK -> users.id)`, `updated_at (TIMESTAMPTZ)`
2. **`programs`:** `id (SERIAL PK)`, `name (UNIQUE)`, `duration_years (SMALLINT, CHECK 1..10)`, `is_active (BOOLEAN)` — admin-managed; no production seed (list and durations to be confirmed)
3. **`users`:** `id (UUID PK)`, `email (UNIQUE)`, `full_name` (from Google OAuth), `program_id (INT NULLABLE, FK -> programs.id)`, `admission_year (SMALLINT NULLABLE)`, `id_card_front_path (TEXT NULLABLE — required for students)`, `id_card_back_path (TEXT NULLABLE — required for students)`, `id_card_uploaded_at (TIMESTAMPTZ NULLABLE)`, `id_card_consent_at (TIMESTAMPTZ NULLABLE)`, `role ('student'|'admin')`, `verification_status ('PENDING'|'APPROVED'|'REVOKED'|'EXPIRED')`, `verified_until (DATE NULLABLE — required for APPROVED students, NULL for admins)`, `expiry_reminder_sent_at (TIMESTAMPTZ NULLABLE)`, `approved_by (FK)`, `approved_at (TIMESTAMPTZ NULLABLE)`, `created_at`
4. **`sports`:** `id (SERIAL PK)`, `name (UNIQUE)`, `daily_quota_override (INT NULLABLE)`, `slot_duration_override (INT NULLABLE)`, `is_active (BOOLEAN)`
5. **`venues`:** `id (SERIAL PK)`, `sport_id (FK)`, `name`, `is_active (BOOLEAN)` — one booking reserves the whole venue (per-player capacity schema pending)
6. **`bookings`:** `id (UUID PK)`, `user_id (FK)`, `venue_id (FK)`, `sport_id (FK)`, `booking_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `status ('CONFIRMED'|'CANCELLED_BY_USER'|'CANCELLED_BY_ADMIN'|'NO_SHOW')`, `cancellation_reason (TEXT NULLABLE)`, `created_at`. For every `CANCELLED_BY_ADMIN` booking, persist the cause in `cancellation_reason` and use that same value in its cancellation email (when a cancellation email is sent; the daily expiry sweep sends no cancellation email): the admin-supplied reason for manual override, the block's `reason` for block preemption, a human-readable cause identifying the action for access revocation, ID-card deletion, or sport/venue deactivation, and `VERIFICATION_EXPIRED` for verification expiry. For `CANCELLED_BY_USER`, store the optional student-supplied reason when provided; it may otherwise be `NULL`.
7. **`admin_blocks`:** `id (UUID PK)`, `venue_id (FK)`, `recurrence_group_id (UUID NULLABLE)`, `block_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `reason`, `created_by (FK)`, `created_at`
8. **`audit_logs`:** `id (UUID PK)`, `actor_id (FK -> users.id)`, `action_type (VARCHAR)`, `target_type (VARCHAR)`, `target_id (VARCHAR)`, `details (JSONB)`, `created_at (TIMESTAMPTZ)`. For `system_settings` schedule changes, `details` must include the complete before/after values and an `effective_at` timestamp so historical utilization can reconstruct operating windows.
9. **`email_outbox`:** `id (UUID PK)`, `to_email`, `template ('VERIFICATION_APPROVED'|'VERIFICATION_REVOKED'|'VERIFICATION_EXPIRING'|'BOOKING_CANCELLED_BY_ADMIN')`, `payload (JSONB)`, `status ('PENDING'|'SENT'|'FAILED')`, `attempts (INT, default 0)`, `next_attempt_at (TIMESTAMPTZ)`, `last_error (TEXT NULLABLE)`, `created_at`, `sent_at (TIMESTAMPTZ NULLABLE)`

## Constraints & Indexes
- **DB-Level Double-Booking Prevention (`btree_gist`):** `EXCLUDE USING gist (venue_id WITH =, tstzrange(start_time, end_time) WITH &&) WHERE (status = 'CONFIRMED')` on `bookings`
- **DB-Level Block Overlap Prevention (`btree_gist`):** `EXCLUDE USING gist (venue_id WITH =, tstzrange(start_time, end_time) WITH &&)` on `admin_blocks`. As written, this constraint is immediate and non-deferrable (checked immediately per row as each row is modified; only `DEFERRABLE INITIALLY IMMEDIATE` defers checks to statement end). A `scope=series` edit must move every row of the `recurrence_group_id` in one `UPDATE` (when dates do not cross) or delete and reinsert the series within one transaction. PostgreSQL supports deferrable exclusion constraints if a future migration explicitly declares one.
- `CHECK (role = 'admin' OR verification_status <> 'APPROVED' OR verified_until IS NOT NULL)` on `users` — an approved student always has an expiry date
- `CHECK (start_time < end_time)` on both `bookings` and `admin_blocks`
- `CHECK` constraints on enum-like string columns: `users.role IN ('student', 'admin')`, `users.verification_status IN ('PENDING', 'APPROVED', 'REVOKED', 'EXPIRED')`, `bookings.status IN ('CONFIRMED', 'CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN', 'NO_SHOW')`, `email_outbox.status IN ('PENDING', 'SENT', 'FAILED')`, `system_settings.quota_scope IN ('per_sport', 'per_court')`
- `idx_bookings_user_date_sport` on `(user_id, booking_date, sport_id)` where `status IN ('CONFIRMED', 'NO_SHOW')`
- `idx_bookings_venue_date` on `(venue_id, booking_date, status)`
- `idx_users_status_verified_until` on `(verification_status, verified_until)` — for the daily expiry jobs
- `idx_blocks_venue_date` on `(venue_id, block_date)`
- `idx_blocks_recurrence_group` on `(recurrence_group_id)` where `recurrence_group_id IS NOT NULL`
- `idx_audit_logs_created` on `(created_at DESC)` and `(actor_id, action_type)`
- `idx_email_outbox_pending` on `(next_attempt_at)` where `status = 'PENDING'`

## Seed Data
- `python -m app.seed` (idempotent) creates the `system_settings` row with the defaults above.
- **Placeholder sports & courts** (editable by admins; the real list is pending): Badminton ×3, Table Tennis ×2, Basketball ×1, Football ×1, Hockey ×1.
- Sample programs are seeded **only** in the development seed, never in production.
